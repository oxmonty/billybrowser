"""Bounded JSON framing shared by Chrome stdio and local sockets."""

import json
import struct

from pydantic import BaseModel, ConfigDict, Field

from .registry import tools

MAX_FRAME = 1024 * 1024
PROTOCOL_VERSION = 1


TOOLS = frozenset(tools())


def read_frame(read):
    def exact(size):
        parts = bytearray()
        while len(parts) < size:
            chunk = read(size - len(parts))
            if not chunk:
                raise EOFError("Connection closed before a complete frame arrived")
            parts.extend(chunk)
        return bytes(parts)

    length = struct.unpack("<I", exact(4))[0]
    if not 0 < length <= MAX_FRAME:
        raise ValueError("Frame size must be between 1 and 1048576 bytes")
    value = json.loads(exact(length).decode("utf-8"))
    if not isinstance(value, dict):
        raise ValueError("Frame must contain a JSON object")
    return value


def encode_frame(value):
    payload = json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode(
        "utf-8"
    )
    if not 0 < len(payload) <= MAX_FRAME:
        raise ValueError("Frame exceeds 1048576 bytes")
    return struct.pack("<I", len(payload)) + payload


def error(message, code="INTERNAL_ERROR"):
    return {"error": {"code": code, "message": str(message)}}


class Request(BaseModel):
    model_config = ConfigDict(strict=True, extra="ignore", allow_inf_nan=False)
    requestId: str | None = Field(default=None, pattern=r"^[A-Za-z0-9_-]{1,64}$")
    tool: str
    args: dict = Field(default_factory=dict)
    expectedOrigin: str | None = Field(default=None, min_length=1, max_length=2048)
    allowUnsafeBrowsing: bool = False
    expiresAt: float | None = None
    protocolVersion: int = PROTOCOL_VERSION
