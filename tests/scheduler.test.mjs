import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const load = async name => import('data:text/javascript;base64,' + Buffer.from(await readFile(new URL(`../extension/${name}.js`, import.meta.url))).toString('base64'));
const { createScheduler } = await load('scheduler');
const { createDebugger } = await load('capture');
const tick = () => new Promise(resolve => setImmediate(resolve));

test('scheduler bounds concurrency and releases capacity after failure', async () => {
  const scheduler = createScheduler(2);
  const releases = [];
  let active = 0, maximum = 0;
  const tasks = Array.from({ length: 4 }, (_, tabId) => scheduler.run({ tabId, mode: 'write' }, async () => {
    maximum = Math.max(maximum, ++active);
    await new Promise(resolve => { releases.push(resolve); });
    active--;
    if (tabId === 0) throw new Error('Failed first operation');
    return tabId;
  }));
  const settled = Promise.allSettled(tasks);
  await tick();
  assert.equal(active, 2);
  releases.splice(0).forEach(release => release());
  await tick();
  assert.equal(active, 2);
  releases.splice(0).forEach(release => release());
  assert.equal((await settled)[0].status, 'rejected');
  assert.equal(maximum, 2);
});

test('foreground actions across tabs wait and reads cannot jump an earlier write', async () => {
  const scheduler = createScheduler();
  let release;
  const order = [];
  const first = scheduler.run({ tabId: 1, mode: 'write', foreground: true }, async () => { order.push('first'); await new Promise(resolve => { release = resolve; }); });
  const second = scheduler.run({ tabId: 2, mode: 'write', foreground: true }, () => { order.push('second'); });
  const third = scheduler.run({ tabId: 2, mode: 'read' }, () => { order.push('third'); });
  await tick();
  assert.deepEqual(order, ['first']);
  release();
  await Promise.all([first, second, third]);
  assert.deepEqual(order, ['first', 'second', 'third']);
});

test('debugger consumers share attachment and detach only once', async () => {
  let attached = 0, detached = 0;
  const manager = createDebugger({ debugger: { attach: async () => { attached++; }, detach: async () => { detached++; } } });
  const [first, second] = await Promise.all([manager.acquire(1), manager.acquire(1)]);
  assert.equal(attached, 1);
  await first(); await first();
  assert.equal(detached, 0);
  await second();
  assert.equal(detached, 1);
});

test('failed debugger attach can be retried and external detach invalidates lease', async () => {
  let fail = true, detachListener, attached = 0, detached = 0;
  const manager = createDebugger({ debugger: { onDetach: { addListener: listener => { detachListener = listener; } }, attach: async () => { attached++; if (fail) throw new Error('busy'); }, detach: async () => { detached++; } } });
  await assert.rejects(manager.acquire(1), /busy/);
  fail = false;
  const release = await manager.acquire(1);
  detachListener({ tabId: 1 });
  await release();
  assert.equal(detached, 0);
  const fresh = await manager.acquire(1);
  await fresh();
  assert.equal(attached, 3);
  assert.equal(detached, 1);
});

test('new debugger consumer waits for in-flight detach before attaching', async () => {
  let finishDetach, attached = 0, onDetach;
  const manager = createDebugger({ debugger: {
    onDetach: { addListener: listener => { onDetach = listener; } },
    attach: async () => { attached++; },
    detach: () => new Promise(resolve => { finishDetach = resolve; }),
  } });
  const release = await manager.acquire(1);
  const releasing = release();
  onDetach({ tabId: 1 });
  const acquiring = manager.acquire(1);
  await tick();
  assert.equal(attached, 1);
  finishDetach();
  await releasing;
  const freshRelease = await acquiring;
  assert.equal(attached, 2);
  const final = freshRelease(); finishDetach(); await final;
});

test('rolling debugger history tracks later requests and rejects detached captures', async () => {
  const { observeDebugger } = await load('capture');
  const eventListeners = new Set(), detachListeners = new Set();
  const api = { debugger: {
    attach: async () => {}, detach: async () => {}, sendCommand: async () => {},
    onEvent: { addListener: listener => eventListeners.add(listener), removeListener: listener => eventListeners.delete(listener) },
    onDetach: { addListener: listener => detachListeners.add(listener), removeListener: listener => detachListeners.delete(listener) },
  } };
  const capture = await observeDebugger(api, createDebugger(api), 1, 'https://example.com', ['network'], 2, 60000);
  const emit = (method, params) => eventListeners.forEach(listener => listener({ tabId: 1 }, method, params));
  for (let i = 0; i < 5; i++) {
    emit('Network.requestWillBeSent', { requestId: String(i), documentURL: 'https://example.com/', request: { method: 'GET', url: 'https://example.com/?secret=value' } });
    emit('Network.responseReceived', { requestId: String(i), response: { status: 200 } });
  }
  assert.equal(capture.read().events.at(-1).requestId, '4');
  assert.equal(capture.read().events.at(-1).type, 'response');
  assert.equal(capture.read().events.length, 2);
  detachListeners.forEach(listener => listener({ tabId: 1 }));
  assert.equal(capture.read().changed, true);
  assert.deepEqual(capture.read().events, []);
  await capture.stop();
  assert.equal(eventListeners.size, 0);
});
