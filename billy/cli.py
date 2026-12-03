"""Machine-readable Billy commands, with backwards-compatible tool invocation."""

import argparse
import json
import os
import stat
import sys

from . import __version__
from .artifacts import save_artifact
from .client import discover, request
from .config import load_config
from .protocol import PROTOCOL_VERSION, error
from .registry import registry, tools, validate_arguments


class Parser(argparse.ArgumentParser):
    def error(self, message):
        raise ValueError(message)


def parser():
    root = Parser(description=__doc__)
    root.add_argument("command", nargs="?", default="status")
    root.add_argument("subject", nargs="?")
    root.add_argument("name", nargs="?")
    root.add_argument("--args", default="{}")
    root.add_argument("--socket")
    root.add_argument("--request-id", help="Caller-selected handle for billy cancel")
    root.add_argument("--timeout", type=float)
    root.add_argument("--config")
    root.add_argument("--output")
    root.add_argument("--format", choices=["json", "markdown"], default="json")
    root.add_argument("--extension-id", default="fgahhfdnbefbjglmhnhpfmcdejppbehh")
    root.add_argument("--install", action="store_true")
    root.add_argument("--upgrade", action="store_true")
    root.add_argument("--version", action="store_true")
    root.add_argument("--apply", action="store_true")
    root.add_argument("--approve", action="store_true")
    root.add_argument("--dry-run", action="store_true")
    root.add_argument("--agent", choices=["codex", "claude"], default="codex")
    root.add_argument("--shell", choices=["bash", "zsh", "fish"], default="bash")
    return root


def doctor(config, socket_path=None):
    from .install import NAME, registration_paths

    checks = []
    manifest_path, launcher = registration_paths()
    try:
        manifest = json.loads(manifest_path.read_text())
        valid = (
            manifest.get("name") == NAME
            and manifest.get("path") == str(launcher)
            and manifest.get("type") == "stdio"
        )
        origins = manifest.get("allowed_origins")
        import re

        valid = (
            valid
            and isinstance(origins, list)
            and bool(origins)
            and all(
                isinstance(value, str) and re.fullmatch(r"chrome-extension://[a-p]{32}/", value)
                for value in origins
            )
        )
        valid = valid and launcher.is_file() and os.access(launcher, os.X_OK)
        valid = (
            valid and not launcher.is_symlink() and stat.S_IMODE(launcher.stat().st_mode) == 0o700
        )
        checks.append({"check": "registration", "ok": bool(valid), "path": str(manifest_path)})
    except (OSError, ValueError):
        checks.append({"check": "registration", "ok": False, "path": str(manifest_path)})
    try:
        path = discover(socket_path)
        response = request({"type": "hello"}, config, str(path), 2)
        result = response.get("result", {})
        checks.append(
            {
                "check": "native_host",
                "ok": result.get("protocolVersion") == PROTOCOL_VERSION,
                "path": str(path),
                "response": response,
            }
        )
    except (OSError, ValueError) as exc:
        checks.append({"check": "native_host", "ok": False, "message": str(exc)})
    return {"ok": all(item["ok"] for item in checks), "checks": checks}


def materialize(value, config):
    if isinstance(value, dict):
        if value.get("mimeType") in ("image/png", "image/jpeg") and isinstance(
            value.get("data"), str
        ):
            import base64

            data = base64.b64decode(value["data"], validate=True)
            jpeg = value["mimeType"] == "image/jpeg"
            if not data.startswith(b"\xff\xd8\xff" if jpeg else b"\x89PNG\r\n\x1a\n"):
                raise ValueError("Artifact image does not match its MIME type")
            saved = save_artifact(data, config, suffix=".jpg" if jpeg else ".png")
            return {**{key: item for key, item in value.items() if key != "data"}, **saved}
        return {key: materialize(item, config) for key, item in value.items()}
    if isinstance(value, list):
        return [materialize(item, config) for item in value]
    return value


def call(tool, args, options, config):
    from . import workflows

    if tool in config.tools.disabled:
        return error(f"Tool disabled: {tool}", "UNKNOWN_TOOL")
    if tool in workflows.registered():
        workflow = workflows.load(str(workflows.directory() / f"{tool}.json"))
        return workflows.replay(
            workflow, args, config, options.socket, options.timeout, options.dry_run
        )
    if tool not in tools():
        return error(f"Unknown tool: {tool}", "UNKNOWN_TOOL")
    validate_arguments(tool, args)
    if tool in ("replay_workflow", "generate_tool_from_workflow"):
        workflow = workflows.load(args.get("workflow", args.get("path")))
        if tool == "generate_tool_from_workflow":
            return {"result": workflows.register(workflow, args.get("approve", False))}
        return workflows.replay(
            workflow,
            args.get("parameters", {}),
            config,
            options.socket,
            options.timeout,
            args.get("dryRun", False),
        )
    validate_arguments(tool, args)
    if tool in config.tools.disabled:
        return error(f"Tool disabled: {tool}", "UNKNOWN_TOOL")
    response = request(
        {"tool": tool, "args": args, "requestId": options.request_id},
        config,
        options.socket,
        options.timeout,
    )
    if "result" not in response:
        return response
    if isinstance(response["result"], dict) and response["result"].get("largeResult") is True:
        from .artifacts import load_host_artifact

        response["result"] = load_host_artifact(response["result"].get("artifact"))
    if tool == "capture_animation" and args.get("filmstrip"):
        from .artifacts import save_filmstrip

        response["result"]["filmstrip"] = save_filmstrip(response["result"].get("frames"), config)
    if tool == "screenshot":
        image = response["result"]
        if options.output:
            materialized = materialize(image, config)
            from pathlib import Path

            path = Path(materialized["path"])
            response["result"] = {
                "mimeType": image["mimeType"],
                **save_artifact(path.read_bytes(), config, options.output),
            }
            path.unlink()
        else:
            response["result"] = materialize(image, config)
    else:
        response["result"] = materialize(response["result"], config)
        result = response["result"]
        if (
            tool == "read_article"
            and isinstance(result, dict)
            and result.get("status") != "complete"
        ):
            code = result.get("errorCode") or (
                "ARTICLE_PAYWALLED" if result.get("status") == "paywalled" else "ARTICLE_INCOMPLETE"
            )
            return {
                "error": {
                    "code": code,
                    "message": "Article is incomplete or unavailable; use your subscription or another authorised source.",
                    "article": result,
                }
            }
        if options.output:
            content = (
                result.get("content")
                if tool == "read_article" and isinstance(result, dict)
                else result
            )
            response["result"] = save_artifact(content, config, options.output)
        elif options.format != "markdown" and len(json.dumps(result)) > 32768:
            response["result"] = {
                "artifact": save_artifact(result, config),
                "summary": {
                    key: result[key]
                    for key in (
                        "title",
                        "status",
                        "wordCount",
                        "durationMs",
                        "observationId",
                        "truncated",
                    )
                    if isinstance(result, dict) and key in result
                },
            }
    return response


def main(argv=None):
    try:
        options = parser().parse_args(argv)
        config = load_config(options.config)
        command = "version" if options.version else options.command
        if command in ("version", "--version"):
            response = {"result": {"version": __version__, "protocolVersion": PROTOCOL_VERSION}}
        elif command == "tools":
            from .workflows import registered

            available = {**tools(), **registered()}
            available = {
                key: value for key, value in available.items() if key not in config.tools.disabled
            }
            if options.subject in ("list", None):
                response = {
                    "result": {
                        key: {"description": value["description"], "mode": value["mode"]}
                        for key, value in available.items()
                    }
                }
            elif options.subject == "describe":
                if options.name not in available:
                    raise ValueError("Unknown tool")
                response = {"result": available[options.name]}
            elif options.subject == "schema":
                response = {"result": dict(registry(), tools=available)}
            else:
                raise ValueError("Expected tools list, describe NAME, or schema")
        elif command == "status":
            response = request({"type": "hello"}, config, options.socket, options.timeout)
        elif command == "doctor":
            result = doctor(config, options.socket)
            response = {"result": result}
            print(json.dumps(response))
            return 0 if result["ok"] else 1
        elif command == "cancel":
            if not options.subject:
                raise ValueError("cancel requires a request ID")
            response = request(
                {"type": "cancel", "requestId": options.subject},
                config,
                options.socket,
                options.timeout,
            )
        elif command == "install":
            from .install import main as install

            install(
                ["--extension-id", options.extension_id]
                + (["--install"] if options.install or options.apply else [])
                + (["--upgrade"] if options.upgrade else [])
                + (["--config", options.config] if options.config else [])
            )
            return 0
        elif command == "uninstall":
            from .install import uninstall

            response = {"result": uninstall(options.apply)}
        elif command == "skill" and options.subject == "install":
            from .install import install_skill

            response = {"result": install_skill(options.agent)}
        elif command == "completion":
            words = " ".join(
                [
                    "call",
                    "tools",
                    "status",
                    "doctor",
                    "version",
                    "install",
                    "uninstall",
                    "skill",
                    "workflow",
                    "cancel",
                    *tools(),
                ]
            )
            if options.shell == "bash":
                script = f"complete -W '{words}' billy\n"
            elif options.shell == "zsh":
                script = f"#compdef billy\n_arguments '1:command:({words})'\n"
            else:
                script = f"complete -c billy -f -a '{words}'\n"
            print(script, end="")
            return 0
        elif command == "workflow":
            from . import workflows

            if options.subject == "list":
                response = {"result": workflows.registered()}
            elif options.subject == "delete":
                response = {"result": workflows.delete(options.name)}
            elif options.subject in ("generate-tool", "replay"):
                workflow = workflows.load(options.name)
                if options.subject == "generate-tool":
                    response = {"result": workflows.register(workflow, options.approve)}
                else:
                    response = workflows.replay(
                        workflow,
                        json.loads(options.args),
                        config,
                        options.socket,
                        options.timeout,
                        options.dry_run,
                    )
            else:
                raise ValueError(
                    "Expected workflow list, delete NAME, generate-tool FILE, or replay FILE"
                )
        else:
            tool = options.subject if command == "call" else command
            args = json.loads(options.args)
            if not isinstance(args, dict):
                raise ValueError("--args must be an object")
            response = call(tool, args, options, config)
            if options.format == "markdown" and "result" in response:
                if tool != "read_article" or options.output:
                    raise ValueError("Markdown output requires read_article without --output")
                print(response["result"]["content"])
                return 0
    except (OSError, EOFError, ValueError, TypeError, KeyError) as exc:
        response = error(exc, "INVALID_ARGUMENT")
    print(json.dumps(response, ensure_ascii=False))
    return 1 if "error" in response else 0


if __name__ == "__main__":
    sys.exit(main())
