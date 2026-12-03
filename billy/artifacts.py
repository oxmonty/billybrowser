"""Private, bounded artifact storage; never overwrite user files."""

import json
import os
from pathlib import Path
import stat
import time
import uuid


def artifact_directory():
    path = Path.home() / ".local/share/billy/artifacts"
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    info = path.lstat()
    if (
        not stat.S_ISDIR(info.st_mode)
        or info.st_uid != os.getuid()
        or stat.S_IMODE(info.st_mode) != 0o700
    ):
        raise ValueError("Artifact directory must be owned by you with mode 0700")
    return path


def save_artifact(data, config, output=None, suffix=".json"):
    if not isinstance(data, bytes):
        data = (data if isinstance(data, str) else json.dumps(data, ensure_ascii=False)).encode()
    limit = config.artifacts.max_storage_mb * 1024 * 1024
    if len(data) > limit:
        raise ValueError("Artifact exceeds configured storage limit")
    directory = artifact_directory()
    entries = []
    for path in directory.iterdir():
        info = path.lstat()
        if stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid():
            if info.st_mtime < time.time() - config.artifacts.retention_hours * 3600:
                path.unlink()
            else:
                entries.append((info.st_mtime, info.st_size, path))
    size = sum(item[1] for item in entries)
    for _, length, path in sorted(entries):
        if size + len(data) <= limit:
            break
        path.unlink()
        size -= length
    path = (
        Path(output).expanduser().absolute() if output else directory / (uuid.uuid4().hex + suffix)
    )
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(data)
    except BaseException:
        path.unlink(missing_ok=True)
        raise
    return {"path": str(path), "bytes": len(data)}


def load_host_artifact(reference):
    """Read a bounded native-host result without following supplied paths or symlinks."""
    if not isinstance(reference, dict) or not isinstance(reference.get("path"), str):
        raise ValueError("Invalid host artifact reference")
    path = Path(reference["path"])
    directory = artifact_directory()
    if not path.is_absolute() or path.parent != directory:
        raise ValueError("Host artifact must be inside Billy's private artifact directory")
    limit = 4 * 1024 * 1024
    expected_size = reference.get("bytes")
    if type(expected_size) is not int or not 0 < expected_size <= limit:
        raise ValueError("Invalid host artifact size")
    directory_fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        info = os.fstat(directory_fd)
        if info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o700:
            raise ValueError("Host artifact directory must be private and owned by you")
        fd = os.open(path.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory_fd)
        with os.fdopen(fd, "rb") as stream:
            info = os.fstat(stream.fileno())
            if (
                not stat.S_ISREG(info.st_mode)
                or info.st_uid != os.getuid()
                or stat.S_IMODE(info.st_mode) != 0o600
            ):
                raise ValueError("Host artifact must be a private regular file owned by you")
            if info.st_size != expected_size:
                raise ValueError("Host artifact size does not match its reference")
            data = stream.read(limit + 1)
            if len(data) != expected_size:
                raise ValueError("Host artifact changed while reading")
    finally:
        os.close(directory_fd)
    value = json.loads(data)
    if not isinstance(value, dict):
        raise ValueError("Host artifact must contain a result object")
    return value


def save_filmstrip(frames, config):
    """Write a self-contained SVG from bounded captured raster images."""
    import base64
    import xml.etree.ElementTree as ET

    if not isinstance(frames, list) or not 1 <= len(frames) <= 10:
        raise ValueError("Filmstrip requires one to ten frames")
    svg = ET.Element(
        "svg", xmlns="http://www.w3.org/2000/svg", width=str(240 * len(frames)), height="190"
    )
    for index, frame in enumerate(frames):
        mime = frame.get("mimeType")
        if mime not in ("image/png", "image/jpeg"):
            raise ValueError("Filmstrip requires PNG or JPEG frames")
        data = base64.b64decode(frame["data"], validate=True)
        if len(data) > 250000 or not data.startswith(
            b"\xff\xd8\xff" if mime == "image/jpeg" else b"\x89PNG\r\n\x1a\n"
        ):
            raise ValueError("Invalid or oversized filmstrip frame")
        ET.SubElement(
            svg,
            "image",
            x=str(index * 240),
            y="0",
            width="240",
            height="160",
            href=f"data:{mime};base64,{base64.b64encode(data).decode()}",
        )
        ET.SubElement(svg, "text", x=str(index * 240 + 8), y="180", fill="black").text = str(
            frame.get("timestamp", "")
        )[:40]
    return save_artifact(
        ET.tostring(svg, encoding="utf-8", xml_declaration=True), config, suffix=".svg"
    )
