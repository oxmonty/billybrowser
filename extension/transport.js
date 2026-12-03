export function postResponse(connection, response) {
  const serialized = JSON.stringify(response);
  const bytes = new TextEncoder().encode(serialized).length;
  if (bytes > 4 * 1024 * 1024) {
    connection.postMessage({ id: response.id, error: { code: 'CAPTURE_LIMIT_EXCEEDED', message: 'Response exceeds the 4 MiB artifact limit.' } });
    return;
  }
  if (bytes <= 500000) { connection.postMessage(response); return; }
  const parts = [];
  // Keep UTF-16 surrogate pairs intact while bounding escaped frame size.
  for (let start = 0; start < serialized.length;) {
    let end = Math.min(serialized.length, start + 65536);
    const last = serialized.charCodeAt(end - 1);
    if (last >= 0xD800 && last <= 0xDBFF) end--;
    parts.push(serialized.slice(start, end)); start = end;
  }
  if (parts.length > 32) {
    connection.postMessage({ id: response.id, error: { code: 'CAPTURE_LIMIT_EXCEEDED', message: 'Response exceeds the 32 chunk artifact limit.' } });
    return;
  }
  parts.forEach((data, index) => connection.postMessage({ id: response.id, chunk: { index, total: parts.length, data } }));
}
