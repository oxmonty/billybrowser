"""Bounded JSON framing shared by Chrome stdio and local sockets."""
import json
import struct

MAX_FRAME = 1024 * 1024
TOOLS = frozenset(('tabs_context', 'tabs_create', 'navigate', 'read_page', 'click', 'fill', 'key', 'screenshot', 'inspect_dom', 'computed_styles', 'debug_capture'))


def read_frame(read):
    def exact(size):
        parts = bytearray()
        while len(parts) < size:
            chunk = read(size - len(parts))
            if not chunk:
                raise EOFError('Connection closed before a complete frame arrived')
            parts.extend(chunk)
        return bytes(parts)
    length = struct.unpack('<I', exact(4))[0]
    if not 0 < length <= MAX_FRAME:
        raise ValueError('Frame size must be between 1 and 1048576 bytes')
    value = json.loads(exact(length).decode('utf-8'))
    if not isinstance(value, dict):
        raise ValueError('Frame must contain a JSON object')
    return value


def encode_frame(value):
    payload = json.dumps(value, ensure_ascii=False, separators=(',', ':'), allow_nan=False).encode('utf-8')
    if not 0 < len(payload) <= MAX_FRAME:
        raise ValueError('Frame exceeds 1048576 bytes')
    return struct.pack('<I', len(payload)) + payload


def error(message):
    return {'error': {'message': str(message)}}
