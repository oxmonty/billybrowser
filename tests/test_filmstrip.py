import os
from pathlib import Path
import stat
import tempfile
import unittest
from unittest.mock import patch
import xml.etree.ElementTree as ET

from billy.artifacts import save_filmstrip
from billy.config import load_config


class FilmstripTests(unittest.TestCase):
    def test_private_self_contained_svg_and_invalid_image(self):
        with tempfile.TemporaryDirectory() as home, patch.dict(os.environ, {"HOME": home}):
            frame = {
                "mimeType": "image/png",
                "data": "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZl8AAAAASUVORK5CYII=",
                "timestamp": 123,
            }
            result = save_filmstrip([frame, frame], load_config())
            path = Path(result["path"])
            self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
            svg = ET.fromstring(path.read_bytes())
            self.assertEqual(len(svg.findall("{http://www.w3.org/2000/svg}image")), 2)
            self.assertIn("data:image/png;base64,", path.read_text())
            with self.assertRaises(ValueError):
                save_filmstrip([dict(frame, mimeType="image/svg+xml")], load_config())
