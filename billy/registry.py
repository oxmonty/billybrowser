"""Application-owned tool metadata shared with the extension."""

import json
from pathlib import Path


def registry():
    return json.loads(Path(__file__).with_name("tools.json").read_text())


def tools():
    return registry()["tools"]


def validate_arguments(tool, args):
    if tool not in tools():
        raise ValueError(f"Unknown tool: {tool}")
    if not isinstance(args, dict):
        raise ValueError("args must be an object")
    validate_schema(tools()[tool]["inputSchema"], args)


def validate_schema(schema, value, path="args"):
    from jsonschema import Draft202012Validator
    from referencing import Registry
    from referencing.exceptions import Unresolvable

    try:
        errors = sorted(
            Draft202012Validator(schema, registry=Registry()).iter_errors(value),
            key=lambda error: str(error.path),
        )
    except Unresolvable as exc:
        raise ValueError("External JSON Schema references are not supported") from exc
    if errors:
        issue = errors[0]
        location = ".".join([path, *map(str, issue.path)])
        raise ValueError(f"{location}: {issue.message}")
