"""Declarative workflows composed only of built-in browser tools."""

import json
import os
from pathlib import Path
import re
import stat
import time
from typing import Any, Literal
from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, Field

from .client import request
from .registry import tools, validate_arguments, validate_schema


class Step(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    tool: str
    args: dict[str, Any] = Field(default_factory=dict)
    expectedOrigin: str | None = None
    expectedSelector: str | None = Field(default=None, min_length=1, max_length=1000)


class Workflow(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    name: str = Field(pattern=r"^[a-z][a-z0-9_]{0,63}$")
    description: str = Field(min_length=1, max_length=1000)
    version: Literal[1] = 1
    parameters: dict = Field(
        default_factory=lambda: {"type": "object", "properties": {}, "additionalProperties": False}
    )
    steps: list[Step] = Field(min_length=1, max_length=100)


def directory():
    path = Path.home() / ".local/share/billy/workflows"
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    info = path.lstat()
    if (
        not stat.S_ISDIR(info.st_mode)
        or info.st_uid != os.getuid()
        or stat.S_IMODE(info.st_mode) != 0o700
    ):
        raise ValueError("Workflow directory must be owned by you with mode 0700")
    return path


def validate(value):
    from jsonschema import Draft202012Validator

    workflow = Workflow.model_validate(value)
    if workflow.name in tools():
        raise ValueError("Workflow name conflicts with a built-in tool")
    Draft202012Validator.check_schema(workflow.parameters)
    builtins = tools()
    forbidden = {
        "replay_workflow",
        "generate_tool_from_workflow",
        "record_workflow",
        "stop_workflow",
    }
    for step in workflow.steps:
        if step.tool not in builtins or step.tool in forbidden:
            raise ValueError(f"Unsupported workflow step: {step.tool}")
        if step.expectedOrigin:
            if origin(step.expectedOrigin) != step.expectedOrigin:
                raise ValueError("expectedOrigin must be an exact origin without path or query")
        elif step.tool not in ("tabs_context", "tabs_create", "navigate"):
            raise ValueError("Workflow page operations require expectedOrigin")
        # Resolve placeholders before full argument validation at replay time.
        if not placeholders(step.args):
            validate_arguments(step.tool, step.args)
    return workflow


def placeholders(value):
    if isinstance(value, dict):
        return any(placeholders(item) for item in value.values())
    if isinstance(value, list):
        return any(placeholders(item) for item in value)
    return isinstance(value, str) and value.startswith("${") and value.endswith("}")


def load(value):
    if isinstance(value, str):
        path = Path(value).expanduser()
        if path.stat().st_size > 1024 * 1024:
            raise ValueError("Workflow exceeds 1 MiB")
        value = json.loads(path.read_text())
    return validate(value)


def metadata(workflow):
    modes = [tools()[step.tool]["mode"] for step in workflow.steps]
    return {
        "description": workflow.description,
        "category": "workflow",
        "mode": "write" if "write" in modes else ("observe" if "observe" in modes else "read"),
        "permissions": ["origin_access"],
        "retryable": False,
        "inputSchema": workflow.parameters,
    }


def registered():
    path = Path.home() / ".local/share/billy/workflows"
    if not path.exists():
        return {}
    directory()
    result = {}
    for path in sorted(path.glob("*.json")):
        if path.is_symlink():
            raise ValueError("Workflow files must not be symbolic links")
        workflow = load(str(path))
        if workflow.name != path.stem:
            raise ValueError("Workflow filename and name differ")
        result[workflow.name] = metadata(workflow)
    return result


def register(workflow, approve=False):
    result = {
        "name": workflow.name,
        "metadata": metadata(workflow),
        "registered": False,
        "workflow": workflow.model_dump(),
    }
    if not approve:
        result["approvalRequired"] = "Review this workflow, then pass --approve to register it."
        return result
    path = directory() / f"{workflow.name}.json"
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w") as stream:
        json.dump(workflow.model_dump(), stream, indent=2)
        stream.write("\n")
    result.update(registered=True, path=str(path))
    return result


def delete(name):
    if not re.fullmatch(r"[a-z][a-z0-9_]{0,63}", name):
        raise ValueError("Invalid workflow name")
    path = directory() / f"{name}.json"
    if path.is_symlink():
        raise ValueError("Refusing to delete symlinked workflow")
    path.unlink()
    return {"deleted": name}


def origin(url):
    parsed = urlsplit(url)
    if (
        parsed.scheme not in ("http", "https")
        or not parsed.netloc
        or parsed.username
        or parsed.password
    ):
        raise ValueError("Workflow origin must be an HTTP(S) origin without credentials")
    return f"{parsed.scheme}://{parsed.netloc}"


def substitute(value, parameters):
    if isinstance(value, dict):
        return {key: substitute(item, parameters) for key, item in value.items()}
    if isinstance(value, list):
        return [substitute(item, parameters) for item in value]
    if placeholders(value):
        key = value[2:-1]
        if key not in parameters:
            raise ValueError(f"Missing workflow parameter: {key}")
        return parameters[key]
    return value


def replay(workflow, parameters, config, socket_path=None, timeout=None, dry_run=False):
    validate_schema(workflow.parameters, parameters, "parameters")
    steps = [(step, substitute(step.args, parameters)) for step in workflow.steps]
    for step, args in steps:
        validate_arguments(step.tool, args)
        if step.tool in config.tools.disabled:
            raise ValueError(f"Tool disabled: {step.tool}")
    if dry_run:
        return {
            "result": {
                "dryRun": True,
                "steps": [dict(tool=step.tool, args=args) for step, args in steps],
            }
        }
    deadline = time.monotonic() + (timeout or config.host.timeout)
    results = []
    for index, (step, args) in enumerate(steps):
        if time.monotonic() >= deadline:
            return {
                "error": {
                    "code": "REQUEST_TIMEOUT",
                    "message": "Workflow deadline expired",
                    "step": index,
                }
            }
        if step.expectedOrigin:
            response = request(
                {"tool": "tabs_context", "args": {}},
                config,
                socket_path,
                deadline - time.monotonic(),
            )
            tabs = response.get("result", {}).get("tabs", [])
            tab = next((tab for tab in tabs if tab["tabId"] == args.get("tabId")), None)
            if not tab or origin(tab["url"]) != origin(step.expectedOrigin):
                return {
                    "error": {
                        "code": "PAGE_CHANGED",
                        "message": "Workflow origin no longer matches",
                        "step": index,
                    }
                }
        if step.expectedSelector:
            wait_deadline = min(deadline, time.monotonic() + 5)
            while True:
                response = request(
                    {
                        "tool": "inspect_dom",
                        "args": {"tabId": args["tabId"], "selector": step.expectedSelector},
                        "expectedOrigin": step.expectedOrigin,
                    },
                    config,
                    socket_path,
                    wait_deadline - time.monotonic(),
                )
                if response.get("result", {}).get("html"):
                    break
                failure = response.get("error")
                if failure and failure.get("message") != "No element matches the selector.":
                    failure["step"] = index
                    return response
                remaining = wait_deadline - time.monotonic()
                if remaining <= 0:
                    return {
                        "error": {
                            "code": "PAGE_CHANGED",
                            "message": "Workflow selector did not appear within its deadline",
                            "step": index,
                        }
                    }
                time.sleep(min(0.1, remaining))
        response = request(
            {"tool": step.tool, "args": args, "expectedOrigin": step.expectedOrigin},
            config,
            socket_path,
            deadline - time.monotonic(),
        )
        if "error" in response:
            response["error"]["step"] = index
            response["completedSteps"] = len(results)
            return response
        results.append(response["result"])
    return {"result": {"name": workflow.name, "completedSteps": len(results), "results": results}}
