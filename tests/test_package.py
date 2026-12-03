"""Package configuration, local CLI and workflow security boundaries."""

import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from pydantic import ValidationError
from billy.config import load_config
from billy.artifacts import save_artifact
from billy import workflows


class PackageTests(unittest.TestCase):
    def setUp(self):
        self.home = tempfile.TemporaryDirectory()
        self.environment = patch.dict(os.environ, {"HOME": self.home.name}, clear=True)
        self.environment.start()

    def tearDown(self):
        self.environment.stop()
        self.home.cleanup()

    def cli(self, *args):
        result = subprocess.run(
            [sys.executable, "-m", "billy", *args], capture_output=True, text=True, timeout=15
        )
        return result, json.loads(result.stdout)

    def test_config_defaults_overrides_and_security_caps(self):
        self.assertEqual(load_config().scheduler.max_concurrent_tabs, 5)
        path = Path(self.home.name) / "settings.toml"
        path.write_text("[host]\nmax_clients = 4\n")
        self.assertEqual(load_config(path).host.max_clients, 4)
        with patch.dict(os.environ, {"BILLY_HOST__MAX_CLIENTS": "8"}):
            self.assertEqual(load_config(path).host.max_clients, 8)
        for value in ("1000", "true", '"5"'):
            with (
                patch.dict(os.environ, {"BILLY_HOST__MAX_CLIENTS": value}),
                self.assertRaises(ValidationError),
            ):
                load_config()
        for setting in (
            "BILLY_CAPTURE__MAX_DURATION_MS",
            "BILLY_CAPTURE__MAX_EVENTS",
            "BILLY_HISTORY__RETENTION_SECONDS",
        ):
            with patch.dict(os.environ, {setting: "99999"}), self.assertRaises(ValidationError):
                load_config()
        path.write_text("[host]\nunknown = 1\n")
        with self.assertRaises(ValidationError):
            load_config(path)

    def test_cli_discovery_and_json_errors(self):
        result, response = self.cli("version")
        self.assertEqual(result.returncode, 0)
        self.assertEqual(response["result"]["protocolVersion"], 1)
        result, response = self.cli("tools", "describe", "read_page")
        self.assertEqual(response["result"]["inputSchema"]["required"], ["tabId"])
        result, response = self.cli("call", "read_page", "--args", '{"tabId":true}')
        self.assertEqual(result.returncode, 1)
        self.assertEqual(response["error"]["code"], "INVALID_ARGUMENT")
        result, response = self.cli("call", "no_such_tool")
        self.assertEqual(result.returncode, 1)

    def test_local_registration_rejects_non_boolean_approval(self):
        value = {"workflow": self.workflow().model_dump(), "approve": "false"}
        result, response = self.cli(
            "call", "generate_tool_from_workflow", "--args", json.dumps(value)
        )
        self.assertEqual(result.returncode, 1)
        self.assertEqual(response["error"]["code"], "INVALID_ARGUMENT")
        self.assertEqual(workflows.registered(), {})
        result, response = self.cli("--version")
        self.assertEqual(result.returncode, 0)
        self.assertEqual(response["result"]["version"], "0.2.0")

    def test_private_artifact_no_overwrite_and_retention(self):
        config = load_config()
        saved = save_artifact("private", config)
        path = Path(saved["path"])
        self.assertEqual(path.read_text(), "private")
        self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
        with self.assertRaises(FileExistsError):
            save_artifact("replacement", config, path)
        os.utime(path, (0, 0))
        save_artifact("new", config)
        self.assertFalse(path.exists())

    def test_host_artifact_rehydrates_only_private_bounded_files(self):
        from billy.artifacts import load_host_artifact

        reference = save_artifact({"content": "article"}, load_config())
        self.assertEqual(load_host_artifact(reference), {"content": "article"})
        path = Path(reference["path"])
        foreign = Path(self.home.name) / "foreign.json"
        foreign.write_text(path.read_text())
        foreign.chmod(0o600)
        with self.assertRaisesRegex(ValueError, "inside Billy"):
            load_host_artifact({**reference, "path": str(foreign)})
        link = path.with_name("linked.json")
        link.symlink_to(path)
        with self.assertRaises(OSError):
            load_host_artifact({**reference, "path": str(link)})
        path.chmod(0o644)
        with self.assertRaisesRegex(ValueError, "private regular"):
            load_host_artifact(reference)
        path.chmod(0o600)
        for length in (True, 0, reference["bytes"] + 1, 4 * 1024 * 1024 + 1):
            with self.subTest(length=length), self.assertRaises(ValueError):
                load_host_artifact({**reference, "bytes": length})
        with (
            patch("billy.artifacts.os.getuid", return_value=os.getuid() + 1),
            self.assertRaises(ValueError),
        ):
            load_host_artifact(reference)

    def test_cli_materializes_rehydrated_capture_and_filmstrip(self):
        import base64
        from billy.cli import call, parser

        config = load_config()
        data = base64.b64encode(b"\xff\xd8\xfftest").decode()
        reference = save_artifact(
            {"frames": [{"mimeType": "image/jpeg", "data": data, "timestamp": 1}]}, config
        )
        options = parser().parse_args(["call", "capture_animation"])
        with patch(
            "billy.cli.request",
            return_value={"result": {"largeResult": True, "artifact": reference}},
        ):
            response = call(
                "capture_animation",
                {"tabId": 1, "selector": "main", "capture": ["frames"], "filmstrip": True},
                options,
                config,
            )
        self.assertEqual(
            Path(response["result"]["frames"][0]["path"]).read_bytes(), b"\xff\xd8\xfftest"
        )
        self.assertNotIn("data", response["result"]["frames"][0])
        self.assertIn("<svg", Path(response["result"]["filmstrip"]["path"]).read_text())

    def workflow(self):
        return workflows.validate(
            {
                "name": "my_read",
                "description": "Read one approved page",
                "parameters": {
                    "type": "object",
                    "properties": {"tab": {"type": "integer"}},
                    "required": ["tab"],
                    "additionalProperties": False,
                },
                "steps": [
                    {
                        "tool": "read_page",
                        "args": {"tabId": "${tab}"},
                        "expectedOrigin": "https://example.com",
                    }
                ],
            }
        )

    def test_workflow_explicit_approval_and_discovery(self):
        workflow = self.workflow()
        self.assertFalse(workflows.register(workflow)["registered"])
        self.assertEqual(workflows.registered(), {})
        result = workflows.register(workflow, True)
        self.assertTrue(result["registered"])
        self.assertEqual(stat.S_IMODE(Path(result["path"]).stat().st_mode), 0o600)
        self.assertIn("my_read", workflows.registered())
        with self.assertRaises(FileExistsError):
            workflows.register(workflow, True)
        workflows.delete("my_read")
        self.assertEqual(workflows.registered(), {})

    def test_installer_persists_explicit_host_configuration(self):
        config_path = Path(self.home.name) / "host settings.toml"
        config_path.write_text("[browser]\ngroup_name = 'Example'\n")
        result, preview = self.cli("install", "--config", str(config_path))
        self.assertEqual(result.returncode, 0)
        import shlex

        launcher = preview["files"][0]["content"]
        self.assertIn("--config " + shlex.quote(str(config_path.resolve())), launcher)

    def test_workflow_schema_does_not_fetch_external_references(self):
        from billy.registry import validate_schema

        with self.assertRaisesRegex(ValueError, "External JSON Schema"):
            validate_schema({"$ref": "https://example.com/remote-schema.json"}, {})

    def test_workflow_wait_retries_only_missing_elements(self):
        workflow = self.workflow()
        workflow.steps[0].expectedSelector = "#ready"
        origin = {"result": {"tabs": [{"tabId": 123, "url": "https://example.com/"}]}}
        missing = {
            "error": {"code": "INTERNAL_ERROR", "message": "No element matches the selector."}
        }
        with patch(
            "billy.workflows.request",
            side_effect=[
                origin,
                missing,
                {"result": {"html": "<div id='ready'></div>"}},
                {"result": {"text": "ready"}},
            ],
        ) as request:
            response = workflows.replay(workflow, {"tab": 123}, load_config())
        self.assertEqual(response["result"]["results"], [{"text": "ready"}])
        self.assertEqual(
            [call.args[0]["tool"] for call in request.call_args_list],
            ["tabs_context", "inspect_dom", "inspect_dom", "read_page"],
        )
        denied = {"error": {"code": "PERMISSION_DENIED", "message": "Site access denied."}}
        with patch("billy.workflows.request", side_effect=[origin, denied]) as request:
            response = workflows.replay(workflow, {"tab": 123}, load_config())
        self.assertEqual(response["error"]["code"], "PERMISSION_DENIED")
        self.assertEqual(request.call_count, 2)

    def test_workflow_dry_run_validates_without_browser(self):
        response = workflows.replay(self.workflow(), {"tab": 123}, load_config(), dry_run=True)
        self.assertEqual(response["result"]["steps"][0]["args"]["tabId"], 123)
        with self.assertRaises(ValueError):
            workflows.replay(self.workflow(), {"tab": "123"}, load_config(), dry_run=True)
        value = self.workflow().model_dump()
        value["steps"][0]["tool"] = "replay_workflow"
        with self.assertRaises(ValueError):
            workflows.validate(value)


if __name__ == "__main__":
    unittest.main()
