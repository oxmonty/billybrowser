import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const { postResponse } = await import('data:text/javascript;base64,' + Buffer.from(await readFile(new URL('../extension/transport.js', import.meta.url))).toString('base64'));

test('large Unicode responses reassemble exactly within bounded native frames', () => {
  const response = { id: 'capture', result: { text: '界😀\\"'.repeat(100000) } };
  const frames = [];
  postResponse({ postMessage: value => frames.push(value) }, response);
  assert.ok(frames.length > 1);
  frames.forEach((frame, index) => {
    assert.equal(frame.chunk.index, index);
    assert.equal(frame.chunk.total, frames.length);
    assert.ok(Buffer.byteLength(JSON.stringify(frame)) < 1024 * 1024);
    assert.ok(Buffer.byteLength(frame.chunk.data) <= 262144);
  });
  assert.deepEqual(JSON.parse(frames.map(frame => frame.chunk.data).join('')), response);
});

test('oversized captures return a small structured error', () => {
  const frames = [];
  postResponse({ postMessage: value => frames.push(value) }, { id: 'large', result: 'x'.repeat(5 * 1024 * 1024) });
  assert.equal(frames.length, 1);
  assert.equal(frames[0].error.code, 'CAPTURE_LIMIT_EXCEEDED');
});
