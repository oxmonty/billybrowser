import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const pageSource = await readFile(new URL('../extension/page.js', import.meta.url), 'utf8');
const workerSource = (await readFile(new URL('../extension/worker.js', import.meta.url), 'utf8')).replace(
  "'./page.js'", JSON.stringify('data:text/javascript;base64,' + Buffer.from(pageSource).toString('base64')));
const { createController: createRawController, originOf, publicURL } = await import('data:text/javascript;base64,' + Buffer.from(workerSource).toString('base64'));
import { webcrypto } from 'node:crypto';
if (!globalThis.crypto) globalThis.crypto = webcrypto;

function createController(api) {
  const controller = createRawController(api);
  const request = controller.request;
  controller.request = message => request({ expiresAt: Date.now() + 180000, ...message });
  return controller;
}

const event = () => { const listeners = []; return { addListener: callback => listeners.push(callback), removeListener: callback => { const index = listeners.indexOf(callback); if (index >= 0) listeners.splice(index, 1); }, emit: (...args) => listeners.forEach(callback => callback(...args)) }; };
function fixture(saved = {}) {
  const stored = { codexGroupId: 7, ...saved };
  const tabs = new Map([[1, { id: 1, groupId: 7, url: 'https://example.com/', status: 'complete' }], [2, { id: 2, groupId: -1, url: 'https://example.com/' }]]);
  const calls = [];
  let group = { id: 7, title: 'Codex', windowId: 1 };
  const native = { onMessage: event(), onDisconnect: event(), postMessage: value => calls.push(['response', value]), disconnect: () => native.onDisconnect.emit() };
  const api = {
    storage: { local: { get: async () => stored, set: async values => Object.assign(stored, values), remove: async key => delete stored[key] } },
    runtime: { id: 'test', getURL: path => `chrome-extension://test/${path}`, sendMessage: async () => {}, connectNative: () => native },
    action: { setBadgeText: async () => {} },
    windows: { create: async () => ({ id: 10 }), remove: async () => {} },
    tabGroups: { get: async id => { if (!group || group.id !== id) throw Error('Missing group'); return group; }, update: async (id, value) => { group = { ...group, id, ...value }; } },
    tabs: {
      get: async id => { if (!tabs.has(id)) throw Error('Missing tab'); return { ...tabs.get(id) }; },
      query: async ({ groupId }) => [...tabs.values()].filter(tab => tab.groupId === groupId),
      create: async options => { const tab = { id: 3, groupId: -1, ...options }; tabs.set(3, tab); return tab; },
      group: async options => { const id = options.groupId || 8; for (const tabId of options.tabIds) tabs.get(tabId).groupId = id; return id; },
      remove: async id => tabs.delete(id),
      update: async (id, options) => { calls.push(['navigate', options]); Object.assign(tabs.get(id), options); },
    },
    scripting: { executeScript: async options => { calls.push(['script', options]); return [{ result: { text: 'safe' } }]; } },
    debugger: { onEvent: event(), attach: async () => calls.push(['attach']), sendCommand: async () => ({ data: 'image' }), detach: async () => calls.push(['detach']) },
  };
  const controller = createController(api);
  const panel = message => controller.panel(message, { id: 'test', url: api.runtime.getURL('panel.html') });
  return { controller, panel, tabs, calls, api, stored, native, rename: title => group.title = title };
}
const tick = () => new Promise(resolve => setImmediate(resolve));
async function approve(f, decision = 'once') {
  await tick();
  const pending = f.controller.state().pending;
  assert.ok(pending);
  await f.panel({ type: 'decision', id: pending.id, decision });
}

test('origins are exact and URL metadata removes secrets', () => {
  assert.equal(originOf('https://example.com:8443/a'), 'https://example.com:8443');
  assert.throws(() => originOf('file:///secret'));
  assert.throws(() => originOf('https://user:pass@example.com'));
  assert.equal(publicURL('https://user:pass@example.com/a?token=secret#password'), 'https://example.com/a?token=%5Bredacted%5D');
});

test('once approves one operation; denial cancels queued mutations', async () => {
  const f = fixture();
  const first = f.controller.request({ id: 1, tool: 'read_page', args: { tabId: 1 } });
  const second = f.controller.request({ id: 2, tool: 'click', args: { tabId: 1, ref: 'x' } });
  const third = f.controller.request({ id: 3, tool: 'fill', args: { tabId: 1, ref: 'x', value: 'x' } });
  await approve(f);
  assert.deepEqual((await first).result, { text: 'safe' });
  await approve(f, 'deny');
  assert.match((await second).error.message, /denied/);
  assert.match((await third).error.message, /canceled/);
  assert.equal(f.calls.filter(([call]) => call === 'script').length, 1);
});

test('always persists only the exact origin and revoke cancels access', async () => {
  const f = fixture();
  const result = f.controller.request({ id: 1, tool: 'read_page', args: { tabId: 1 } });
  await approve(f, 'always');
  await result;
  assert.deepEqual(f.stored.codexOrigins, ['https://example.com']);
  const restored = createController(f.api);
  assert.ok((await restored.request({ id: 2, tool: 'read_page', args: { tabId: 1 } })).result);
  f.tabs.get(1).url = 'https://sub.example.com/';
  const sub = restored.request({ id: 3, tool: 'read_page', args: { tabId: 1 } });
  await tick();
  assert.equal(restored.state().pending.origin, 'https://sub.example.com');
  await restored.panel({ type: 'disconnect' }, { id: 'test', url: f.api.runtime.getURL('panel.html') });
  assert.ok((await sub).error);
  await f.panel({ type: 'revoke', origin: 'https://example.com' });
  assert.deepEqual(f.stored.codexOrigins, []);
});

test('allowUnsafeBrowsing skips prompts only for that request without persisting grants', async () => {
  const f = fixture();
  f.api.windows.create = async () => { throw new Error('Unexpected approval popup'); };
  assert.ok((await f.controller.request({ id: 1, tool: 'navigate', args: { tabId: 1, url: 'https://other.example/' }, allowUnsafeBrowsing: true })).result);
  assert.ok((await f.controller.request({ id: 2, tool: 'read_page', args: { tabId: 1 }, allowUnsafeBrowsing: true })).result);
  assert.equal(f.controller.state().pending, null);
  assert.deepEqual(f.controller.state().grants, []);
  assert.equal(f.stored.codexOrigins, undefined);
  for (const allowUnsafeBrowsing of [undefined, false]) {
    const request = f.controller.request({ id: 3, tool: 'read_page', args: { tabId: 1 }, allowUnsafeBrowsing });
    await approve(f, 'deny');
    assert.match((await request).error.message, /denied/);
  }
});

test('allowUnsafeBrowsing preserves tab isolation, URL validation, deadlines and page checks', async () => {
  const f = fixture();
  const request = (tool, args, extra = {}) => f.controller.request({ id: 1, tool, args, allowUnsafeBrowsing: true, ...extra });
  assert.match((await request('read_page', { tabId: 2 })).error.message, /outside/);
  for (const url of ['file:///secret', 'chrome://settings', 'https://user:pass@example.com/']) {
    assert.match((await request('navigate', { tabId: 1, url })).error.message, /HTTP/);
  }
  assert.match((await request('read_page', { tabId: 1 }, { expiresAt: 1 })).error.message, /expired/);
  for (const allowUnsafeBrowsing of ['true', 1, null]) {
    assert.match((await request('read_page', { tabId: 1 }, { allowUnsafeBrowsing })).error.message, /Invalid/);
  }
  f.api.scripting.executeScript = async () => { f.tabs.get(1).url = 'https://changed.example/'; return [{ result: { text: 'discard me' } }]; };
  assert.match((await request('read_page', { tabId: 1 })).error.message, /navigated/);
  f.api.scripting.executeScript = async () => { await f.panel({ type: 'disconnect' }); return [{ result: { prepared: true } }]; };
  assert.match((await request('click', { tabId: 1, ref: 'x' })).error.message, /canceled/);
});

test('unmanaged tabs and renamed groups are never adopted', async () => {
  const f = fixture({ codexOrigins: ['https://example.com'] });
  assert.match((await f.controller.request({ id: 1, tool: 'read_page', args: { tabId: 2 } })).error.message, /outside/);
  f.rename('Personal');
  assert.match((await f.controller.request({ id: 2, tool: 'read_page', args: { tabId: 1 } })).error.message, /outside/);
  assert.deepEqual((await f.controller.request({ id: 3, tool: 'tabs_context' })).result.tabs, []);
  assert.equal(f.calls.length, 0);
});

test('navigation during approval or a read discards observations', async () => {
  const f = fixture();
  const result = f.controller.request({ id: 1, tool: 'read_page', args: { tabId: 1 } });
  await tick();
  f.tabs.get(1).url = 'https://private.example/';
  await approve(f);
  assert.match((await result).error.message, /navigated/);
  assert.equal(f.calls.length, 0);
  f.tabs.get(1).url = 'https://example.com/';
  f.api.scripting.executeScript = async () => { f.tabs.get(1).url = 'https://private.example/'; return [{ result: { text: 'private secret' } }]; };
  const read = f.controller.request({ id: 2, tool: 'read_page', args: { tabId: 1 } });
  await approve(f);
  assert.ok((await read).error);
});

test('screenshot rejects redirected origin and always detaches', async () => {
  const f = fixture({ codexOrigins: ['https://example.com'] });
  f.api.debugger.sendCommand = async () => { f.tabs.get(1).url = 'https://private.example/'; return { data: 'private image' }; };
  const result = await f.controller.request({ id: 1, tool: 'screenshot', args: { tabId: 1 } });
  assert.match(result.error.message, /navigated/);
  assert.deepEqual(f.calls, [['attach'], ['detach']]);
});

test('only own panel accepts approval and queue is bounded', async () => {
  const f = fixture();
  await assert.rejects(f.controller.panel({ type: 'connect' }, { id: 'test', url: 'https://example.com', tab: { id: 1 } }), /Only/);
  const pending = Array.from({ length: 20 }, (_, id) => f.controller.request({ id, tool: 'read_page', args: { tabId: 1 } }));
  assert.match((await f.controller.request({ id: 21, tool: 'read_page', args: { tabId: 1 } })).error.message, /full/);
  await tick();
  await f.panel({ type: 'disconnect' });
  assert.ok((await Promise.all(pending)).every(response => response.error));
});

test('native port connection responds and disconnect aborts pending operations', async () => {
  const f = fixture();
  assert.equal((await f.panel({ type: 'connect' })).connected, true);
  f.native.onMessage.emit({ id: 'request', tool: 'tabs_context', expiresAt: Date.now() + 180000 });
  await tick();
  assert.equal(f.calls[0][1].id, 'request');
  const read = f.controller.request({ id: 'pending', tool: 'read_page', args: { tabId: 1 } });
  await tick();
  f.native.onDisconnect.emit();
  assert.match((await read).error.message, /disconnected/);
  assert.equal(f.controller.state().connected, false);
});

test('stored grant is rolled back if native disconnects during approval persistence', async () => {
  const f = fixture();
  await f.panel({ type: 'connect' });
  const request = f.controller.request({ id: 1, tool: 'read_page', args: { tabId: 1 } });
  await tick();
  const originalSet = f.api.storage.local.set;
  let finish;
  f.api.storage.local.set = async value => {
    await originalSet(value);
    if (value.codexOrigins.length) await new Promise(resolve => { finish = resolve; });
  };
  const approval = f.panel({ type: 'decision', id: f.controller.state().pending.id, decision: 'always' });
  await tick();
  f.native.onDisconnect.emit();
  finish();
  await assert.rejects(approval, /expired/);
  assert.ok((await request).error);
  assert.deepEqual(f.stored.codexOrigins, []);
});

test('screenshot rejects oversized output and detaches after capture error', async () => {
  const f = fixture({ codexOrigins: ['https://example.com'] });
  f.api.debugger.sendCommand = async () => ({ data: 'x'.repeat(900001) });
  assert.match((await f.controller.request({ id: 1, tool: 'screenshot', args: { tabId: 1 } })).error.message, /limit/);
  f.api.debugger.sendCommand = async () => { throw Error('capture failed'); };
  assert.match((await f.controller.request({ id: 2, tool: 'screenshot', args: { tabId: 1 } })).error.message, /capture failed/);
  assert.equal(f.calls.filter(([call]) => call === 'detach').length, 2);
});

import vm from 'node:vm';
const { pageOperation } = await import('data:text/javascript;base64,' + Buffer.from(pageSource).toString('base64'));
function pageContext(overrides = {}) {
  return { location: { href: 'https://example.com/' }, getComputedStyle: () => ({ visibility: 'visible', display: 'block' }),
    args: ['click', { ref: 'old:1' }, 'https://example.com/'], ...overrides };
}
function runPage(context) {
  if (context.args.length === 3) context.args.push(Date.now() + 10000);
  return vm.runInNewContext(`(${pageOperation.toString()})(...args)`, context);
}

test('deferred page injection rejects an expired click before touching the DOM', () => {
  let clicked = false;
  const node = { click: () => { clicked = true; } };
  assert.throws(() => runPage(pageContext({
    args: ['click', {ref: 'current:1'}, 'https://example.com/', 1],
    __codexChromeRefs: {url: 'https://example.com/', refs: new Map([['current:1', node]])},
  })), /deadline expired/);
  assert.equal(clicked, false);
});

test('page operations reject changed documents and stale element references', () => {
  assert.throws(() => runPage(pageContext({ location: { href: 'https://private.example/' } })), /Page changed/);
  assert.throws(() => runPage(pageContext()), /Stale/);
  const node = { isConnected: false, getClientRects: () => [1] };
  assert.throws(() => runPage(pageContext({ __codexChromeRefs: { url: 'https://example.com/', refs: new Map([['old:1', node]]) } })), /Stale/);
});

test('page fill uses native input setter and emits input/change without returning its value', () => {
  const events = [];
  class Input { set value(value) { this.saved = value; } }
  const node = new Input();
  Object.assign(node, { isConnected: true, tagName: 'INPUT', getClientRects: () => [1], closest: () => null,
    matches: selector => selector === 'input,textarea', focus: () => events.push('focus'), dispatchEvent: event => events.push(event.type) });
  const result = runPage(pageContext({ args: ['fill', { ref: 'current:1', value: 'secret' }, 'https://example.com/'],
    HTMLInputElement: Input, Event: class { constructor(type) { this.type = type; } },
    __codexChromeRefs: { url: 'https://example.com/', refs: new Map([['current:1', node]]) } }));
  assert.equal(node.saved, 'secret');
  assert.equal(JSON.stringify(result), '{"filled":true}');
  assert.deepEqual(events, ['focus', 'input', 'change']);
});

test('revocation during debugger detach cannot return a captured screenshot', async () => {
  const f = fixture({ codexOrigins: ['https://example.com'] });
  f.api.debugger.detach = async () => { await f.panel({ type: 'revoke', origin: 'https://example.com' }); };
  const result = await f.controller.request({ id: 1, tool: 'screenshot', args: { tabId: 1 } });
  assert.match(result.error.message, /canceled/);
});

test('queued mutation expires while an earlier request holds approval', async () => {
  const originalNow = Date.now;
  let now = originalNow();
  Date.now = () => now;
  try {
    const f = fixture();
    const first = f.controller.request({ id: 1, tool: 'read_page', expiresAt: now + 100000, args: { tabId: 1 } });
    const second = f.controller.request({ id: 2, tool: 'click', expiresAt: now + 1000, args: { tabId: 1, ref: 'x' } });
    await tick();
    now += 1001;
    await approve(f);
    assert.ok((await first).result);
    assert.match((await second).error.message, /deadline expired/);
    assert.equal(f.controller.state().pending, null);
    assert.deepEqual(f.calls.filter(([call]) => call === 'script').map(([, options]) => options.args[0]), ['read_page']);
  } finally { Date.now = originalNow; }
});

test('expired request cannot mutate after its approval is resolved', async () => {
  const originalNow = Date.now;
  let now = originalNow();
  Date.now = () => now;
  try {
    const f = fixture();
    const result = f.controller.request({ id: 1, tool: 'navigate', expiresAt: now + 1000, args: { tabId: 1, url: 'https://new.example/' } });
    await tick();
    now += 1001;
    await approve(f);
    assert.match((await result).error.message, /deadline expired/);
    assert.equal(f.calls.length, 0);
  } finally { Date.now = originalNow; }
});

test('native protocol requires a finite request deadline', async () => {
  const f = fixture();
  const raw = createRawController(f.api);
  for (const expiresAt of [undefined, null, '123', Infinity, NaN]) {
    const result = await raw.request({ id: 1, tool: 'tabs_create', expiresAt });
    assert.match(result.error.message, /Invalid/);
  }
  assert.equal(f.tabs.size, 2);
});

 test('upgrade retains the saved group and new tabs use yellow Billy branding', async () => {
  const f = fixture();
  const existing = await f.controller.request({ id: 1, tool: 'tabs_context' });
  assert.equal(existing.result.tabs[0].tabId, 1);
  assert.equal((await f.api.tabGroups.get(7)).title, 'Billy');
  assert.equal((await f.api.tabGroups.get(7)).color, 'yellow');
  const created = await f.controller.request({ id: 2, tool: 'tabs_create' });
  assert.equal(created.result.url, 'about:blank');
  assert.equal(f.tabs.get(created.result.tabId).active, true);
  assert.equal(f.tabs.get(created.result.tabId).groupId, 7);
  assert.equal((await f.api.tabGroups.get(7)).color, 'yellow');
 });

 test('startup connects automatically and respects a persisted manual disconnect', async () => {
  const f = fixture();
  await f.controller.start();
  assert.equal(f.controller.state().connected, true);
  await f.panel({ type: 'disconnect' });
  assert.equal(f.stored.autoConnectDisabled, true);
  await f.controller.start();
  assert.equal(f.controller.state().connected, false);
  const restarted = createController(f.api);
  await restarted.start();
  assert.equal(restarted.state().connected, false);
  await f.panel({ type: 'connect' });
  assert.equal(f.stored.autoConnectDisabled, false);
  assert.equal(f.controller.state().connected, true);
 });

function feedbackContext(reduced = false) {
  const animations = [];
  const timers = new Map();
  let timerId = 0;
  const makeNode = () => ({
    style: {}, attributes: {}, children: [], isConnected: true,
    setAttribute(name, value) { this.attributes[name] = value; },
    append(...nodes) { this.children.push(...nodes); },
    attachShadow() { this.shadow = makeNode(); return this.shadow; },
    remove() { this.isConnected = false; },
    animate(frames, options) {
      const animation = { frames, options, canceled: false, cancel() { this.canceled = true; } };
      animations.push(animation);
      return animation;
    },
  });
  const target = { isConnected: true, getClientRects: () => [1], closest: () => null,
    scrollIntoView() { this.scrolled = true; },
    getBoundingClientRect: () => ({ left: 100, top: 80, width: 40, height: 20 }),
    click() { this.clicks = (this.clicks || 0) + 1; } };
  const context = pageContext({
    document: { createElement: makeNode, createElementNS: makeNode, documentElement: makeNode() },
    matchMedia: () => ({ matches: reduced }), innerWidth: 800, innerHeight: 600,
    setTimeout(callback) { timers.set(++timerId, callback); return timerId; },
    clearTimeout(id) { timers.delete(id); },
    __codexChromeRefs: { url: 'https://example.com/', refs: new Map([['old:1', target]]) },
  });
  return { context, target, animations, timers };
}

test('click feedback is noninteractive, reused, and removed after activity', () => {
  const f = feedbackContext();
  runPage(f.context);
  const overlay = f.context.__billyFeedback;
  assert.equal(f.target.clicks, 1);
  assert.equal(f.target.scrolled, true);
  assert.equal(overlay.host.attributes['aria-hidden'], 'true');
  assert.ok('inert' in overlay.host.attributes);
  assert.match(overlay.host.style.cssText, /pointer-events:none!important/);
  assert.equal(overlay.cursor.style.transform, 'translate(120px, 90px)');
  assert.equal(f.animations.length, 3);
  runPage(f.context);
  assert.equal(f.context.document.documentElement.children.length, 1);
  assert.equal(f.target.clicks, 2);
  assert.equal(f.animations[0].canceled, false);
  assert.equal(f.animations[1].canceled, true);
  assert.equal(f.timers.size, 1);
  [...f.timers.values()][0]();
  assert.equal(overlay.host.isConnected, false);
  assert.equal(f.context.__billyFeedback, undefined);
});

test('reduced motion uses static feedback and overlay failures never block clicks', () => {
  const f = feedbackContext(true);
  runPage(f.context);
  assert.equal(f.animations.length, 0);
  assert.ok(f.context.__billyFeedback.ring);
  assert.equal(f.target.clicks, 1);
  const broken = feedbackContext();
  broken.context.document.createElement = () => { throw Error('Overlay blocked'); };
  runPage(broken.context);
  assert.equal(broken.target.clicks, 1);
});

test('activity records safe metadata, persists, and is bounded across reloads', async () => {
  const f = fixture({ codexOrigins: ['https://example.com'] });
  await f.controller.request({ id: 'secret-request', tool: 'fill', args: { tabId: 1, ref: 'secret-ref', value: 'secret-password' } });
  await f.controller.request({ id: 2, tool: 'navigate', args: { tabId: 1, url: 'https://example.com/private-token?code=secret-code#secret' } });
  await tick();
  const stored = JSON.stringify(f.stored.billyActivity);
  for (const secret of ['secret-request', 'secret-ref', 'secret-password', 'private-token', 'secret-code', 'safe']) assert.equal(stored.includes(secret), false);
  assert.equal(f.stored.billyActivity[1].origin, 'https://example.com');
  assert.equal(f.stored.billyActivity[0].status, 'completed');
  const restored = createController(f.api);
  await restored.ready;
  assert.equal(restored.state().activity.length, 2);
  for (let id = 3; id < 110; id++) await f.controller.request({ id, tool: 'tabs_context' });
  await tick();
  assert.equal(f.stored.billyActivity.length, 100);
  assert.equal(f.controller.state().activity.length, 100);
});

test('activity reports approval and failures, and clear does not resurrect pending actions', async () => {
  const f = fixture();
  let action = f.controller.request({ id: 1, tool: 'read_page', args: { tabId: 1 } });
  await tick();
  assert.equal(f.controller.state().activity[0].status, 'awaiting approval');
  await approve(f, 'deny');
  await action;
  await tick();
  assert.equal(f.stored.billyActivity[0].status, 'failed');
  action = f.controller.request({ id: 2, tool: 'read_page', args: { tabId: 1 } });
  await tick();
  await f.panel({ type: 'clearHistory' });
  await approve(f);
  await action;
  await tick();
  assert.deepEqual(f.stored.billyActivity, []);
  assert.deepEqual(f.controller.state().activity, []);
  await assert.rejects(f.controller.panel({ type: 'clearHistory' }, { id: 'test', url: 'https://example.com/' }), /Only/);
});

test('history storage failures do not change action outcomes and interrupted entries are labeled', async () => {
  const f = fixture({ billyActivity: [{ id: 'old', tool: 'click', time: 1, status: 'running', origin: 'https://example.com/private?secret=1', value: 'secret' }] });
  await f.controller.ready;
  assert.equal(f.controller.state().activity[0].status, 'interrupted');
  assert.equal(f.controller.state().activity[0].origin, 'https://example.com');
  assert.equal('value' in f.controller.state().activity[0], false);
  f.api.storage.local.set = async () => { throw Error('Storage full'); };
  const result = await f.controller.request({ id: 1, tool: 'tabs_context' });
  assert.ok(result.result);
  await tick();
  assert.match(f.controller.state().historyError, /Could not save/);
});

 test('new-site popup uses shared approval controls, closes, and saved grants skip it', async () => {
  const f = fixture();
  const opened = [], closed = [];
  f.api.windows.create = async options => { opened.push(options); return { id: 10 }; };
  f.api.windows.remove = async id => { closed.push(id); };
  const action = f.controller.request({ id: 1, tool: 'read_page', args: { tabId: 1 } });
  await tick();
  assert.equal(opened[0].url, 'chrome-extension://test/panel.html?view=approval');
  const sender = { id: 'test', url: opened[0].url, tab: { id: 9 } };
  await f.controller.panel({ type: 'decision', id: f.controller.state().pending.id, decision: 'always' }, sender);
  assert.ok((await action).result);
  assert.deepEqual(closed, [10]);
  await f.controller.request({ id: 2, tool: 'read_page', args: { tabId: 1 } });
  assert.equal(opened.length, 1);
  await f.controller.panel({ type: 'revoke', origin: 'https://example.com' }, sender);
  assert.deepEqual(f.stored.codexOrigins, []);
 });

 test('closing popup cancels pending action and late windows are removed', async () => {
  const f = fixture();
  let action = f.controller.request({ id: 1, tool: 'read_page', args: { tabId: 1 } });
  await tick();
  f.controller.windowClosed(10);
  assert.match((await action).error.message, /window closed/);
  let finish;
  const closed = [];
  f.api.windows.create = () => new Promise(resolve => { finish = resolve; });
  f.api.windows.remove = async id => { closed.push(id); };
  action = f.controller.request({ id: 2, tool: 'read_page', args: { tabId: 1 } });
  await tick();
  await approve(f, 'deny');
  assert.ok((await action).error);
  finish({ id: 11 });
  await tick();
  assert.deepEqual(closed, [11]);
 });

 test('popup creation failure preserves sidebar approval', async () => {
  const f = fixture();
  f.api.windows.create = async () => { throw Error('Window unavailable'); };
  const action = f.controller.request({ id: 1, tool: 'read_page', args: { tabId: 1 } });
  await tick();
  assert.match(f.controller.state().error, /side panel/);
  await approve(f);
  assert.ok((await action).result);
 });

 test('permission revoked during cursor movement prevents the actual click', async () => {
  const f = fixture({ codexOrigins: ['https://example.com'] });
  const phases = [];
  f.api.scripting.executeScript = async options => {
    phases.push(options.args[4]);
    await f.panel({ type: 'revoke', origin: 'https://example.com' });
    return [{ result: { prepared: true } }];
  };
  const result = await f.controller.request({ id: 1, tool: 'click', args: { tabId: 1, ref: 'current:1' } });
  assert.match(result.error.message, /canceled/);
  assert.deepEqual(phases, ['prepare']);
 });

 test('page change during cursor movement prevents the actual click', async () => {
  const f = fixture({ codexOrigins: ['https://example.com'] });
  const phases = [];
  f.api.scripting.executeScript = async options => {
    phases.push(options.args[4]);
    f.tabs.get(1).url = 'https://example.com/changed';
    return [{ result: { prepared: true } }];
  };
  const result = await f.controller.request({ id: 1, tool: 'click', args: { tabId: 1, ref: 'current:1' } });
  assert.match(result.error.message, /navigated/);
  assert.deepEqual(phases, ['prepare']);
 });

test('debug capture bounds output and excludes network credentials and bodies', async () => {
  const f = fixture({ codexOrigins: ['https://example.com'] });
  f.api.debugger.sendCommand = async (_target, method) => {
    if (method === 'Runtime.enable') {
      f.api.debugger.onEvent.emit({ tabId: 1 }, 'Runtime.executionContextCreated', { context: { id: 1, origin: 'https://example.com' } });
      f.api.debugger.onEvent.emit({ tabId: 1 }, 'Runtime.consoleAPICalled', { executionContextId: 2, type: 'log', args: [{ value: 'secret-other-origin' }] });
      f.api.debugger.onEvent.emit({ tabId: 1 }, 'Runtime.consoleAPICalled', { executionContextId: 1, type: 'log', args: [{ value: 'hello' }] });
    }
    if (method === 'Network.enable') {
      for (let i = 0; i < 110; i++) f.api.debugger.onEvent.emit({ tabId: 1 }, 'Network.requestWillBeSent', {
        type: 'Fetch', documentURL: 'https://example.com/', requestId: String(i), request: { method: 'GET', url: 'https://example.com/api?token=private', headers: { Authorization: 'secret' }, postData: 'secret-body' },
      });
    }
  };
  const response = await f.controller.request({ id: 1, tool: 'debug_capture', args: { tabId: 1, durationMs: 100 } });
  assert.equal(response.result.events.length, 100);
  assert.equal(response.result.truncated, true);
  assert.equal(response.result.events[0].text, 'hello');
  assert.equal(JSON.stringify(response).includes('private'), false);
  assert.equal(JSON.stringify(response).includes('secret'), false);
  assert.deepEqual(f.calls.filter(([name]) => ['attach', 'detach'].includes(name)), [['attach'], ['detach']]);
});

test('debug capture discards navigation and detaches on failure', async () => {
  const f = fixture({ codexOrigins: ['https://example.com'] });
  f.api.debugger.sendCommand = async () => f.api.debugger.onEvent.emit({ tabId: 1 }, 'Network.requestWillBeSent', {
    type: 'Document', requestId: '1', request: { method: 'GET', url: 'https://private.example/' },
  });
  let response = await f.controller.request({ id: 1, tool: 'debug_capture', args: { tabId: 1, durationMs: 100 } });
  assert.match(response.error.message, /navigated/);
  f.api.debugger.sendCommand = async () => { throw Error('Debugger error'); };
  response = await f.controller.request({ id: 2, tool: 'debug_capture', args: { tabId: 1, durationMs: 100 } });
  assert.match(response.error.message, /Debugger error/);
  assert.equal(f.calls.filter(([name]) => name === 'detach').length, 2);
});
