"""Validated defaults, optional user TOML and explicit environment overrides."""

import json
import os
from pathlib import Path
import tomllib
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class Settings(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)


class HostSettings(Settings):
    timeout: float = Field(default=180, gt=0, le=600)
    max_clients: int = Field(default=16, ge=1, le=64)


class PermissionSettings(Settings):
    timeout: float = Field(default=120, ge=1, le=120)
    popup_retries: int = Field(default=3, ge=1, le=5)
    retry_delay_ms: int = Field(default=1000, ge=0, le=10000)


class BrowserSettings(Settings):
    max_pending: int = Field(default=20, ge=1, le=20)
    group_name: str = Field(default="Billy", min_length=1, max_length=50, pattern=r"\S")
    group_color: Literal[
        "grey", "blue", "red", "yellow", "green", "pink", "purple", "cyan", "orange"
    ] = "yellow"


class SchedulerSettings(Settings):
    max_concurrent_tabs: int = Field(default=5, ge=1, le=16)


class CaptureSettings(Settings):
    max_duration_ms: int = Field(default=5000, ge=100, le=5000)
    max_events: int = Field(default=1000, ge=1, le=1000)


class ScreenshotSettings(Settings):
    quality: int = Field(default=60, ge=1, le=100)


class RetrySettings(Settings):
    max_attempts: int = Field(default=3, ge=1, le=5)
    initial_delay_ms: int = Field(default=250, ge=0, le=10000)


class HistorySettings(Settings):
    enabled: bool = False
    retention_seconds: int = Field(default=60, ge=1, le=60)


class ArtifactSettings(Settings):
    retention_hours: int = Field(default=24, ge=1, le=720)
    max_storage_mb: int = Field(default=250, ge=1, le=1024)


class ToolSettings(Settings):
    disabled: list[str] = Field(default_factory=list)


class Config(Settings):
    host: HostSettings = Field(default_factory=HostSettings)
    permissions: PermissionSettings = Field(default_factory=PermissionSettings)
    browser: BrowserSettings = Field(default_factory=BrowserSettings)
    scheduler: SchedulerSettings = Field(default_factory=SchedulerSettings)
    capture: CaptureSettings = Field(default_factory=CaptureSettings)
    screenshot: ScreenshotSettings = Field(default_factory=ScreenshotSettings)
    retry: RetrySettings = Field(default_factory=RetrySettings)
    history: HistorySettings = Field(default_factory=HistorySettings)
    artifacts: ArtifactSettings = Field(default_factory=ArtifactSettings)
    tools: ToolSettings = Field(default_factory=ToolSettings)


def load_config(path=None):
    data = tomllib.loads(Path(__file__).with_name("config.toml").read_text())
    explicit = path or os.environ.get("BILLY_CONFIG")
    user = Path(explicit).expanduser() if explicit else Path.home() / ".config/billy/config.toml"
    if explicit or user.exists():
        overrides = tomllib.loads(user.read_text())
        for section, values in overrides.items():
            if isinstance(values, dict) and isinstance(data.get(section), dict):
                data[section].update(values)
            else:
                data[section] = values
    for name, value in os.environ.items():
        if name.startswith("BILLY_") and "__" in name:
            section, key = name[6:].lower().split("__", 1)
            try:
                value = json.loads(value)
            except json.JSONDecodeError:
                pass
            data.setdefault(section, {})[key] = value
    return Config.model_validate(data)
