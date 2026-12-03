#!/usr/bin/env python3
"""Compatibility entry point; install Billy or run from its checkout."""

from pathlib import Path
import sys

root = Path(__file__).resolve().parents[3]
if (root / "billy").is_dir():
    sys.path.insert(0, str(root))
from billy.protocol import *  # noqa: F403,E402
