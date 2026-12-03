import { pageOperation } from './page.js';

const HOST = 'com.oxmonty.codex_chrome';
const MAX_PENDING = 20;
const TOOLS = new Set(['tabs_context', 'tabs_create', 'navigate', 'read_page', 'click', 'fill', 'key', 'screenshot', 'inspect_dom', 'computed_styles', 'debug_capture']);

export function originOf(value) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Only HTTP(S) URLs without credentials are supported.');
  return url.origin;
}

export function publicURL(value) {
  try {
    const url = new URL(value);
    url.username = ''; url.password = ''; url.hash = '';
    for (const name of [...url.searchParams.keys()]) url.searchParams.set(name, '[redacted]');
    return url.href;
  } catch { return ''; }
}

export function createController(api) {
  let port = null;
  let groupId = null;
  let grants = new Set();
  let activity = [];
  let historyTail = Promise.resolve();
  let historyError = null;
  let pending = null;
  let approvalWindowId = null;
  let error = null;
  let epoch = 0;
  let count = 0;
  let tail = Promise.resolve();
  let panelTail = Promise.resolve();
  const ready = api.storage.local.get(['codexGroupId', 'codexOrigins', 'billyActivity']).then(saved => {
    activity = (Array.isArray(saved.billyActivity) ? saved.billyActivity : [])
      .filter(item => item && TOOLS.has(item.tool) && Number.isFinite(item.time) && typeof item.id === 'string')
      .slice(-100).map(item => ({ id: item.id, time: item.time, tool: item.tool,
        status: ['completed', 'failed'].includes(item.status) ? item.status : 'interrupted',
        origin: (() => { try { return originOf(item.origin); } catch { return null; } })() }));
    groupId = Number.isInteger(saved.codexGroupId) ? saved.codexGroupId : null;
    grants = new Set((Array.isArray(saved.codexOrigins) ? saved.codexOrigins : []).filter(origin => {
      try { return originOf(origin) === origin; } catch { return false; }
    }));
  });
  const state = () => ({ connected: port !== null, pending: pending ? { id: pending.id, origin: pending.origin, tool: pending.tool, tabId: pending.tabId } : null, grants: [...grants].sort(), error, activity: activity.map(item => ({ ...item })), historyError });
  function broadcast() {
    void api.runtime.sendMessage({ type: 'stateChanged', state: state() }).catch(() => {});
    void api.action.setBadgeText({ text: pending ? '?' : '' }).catch(() => {});
  }
  function saveActivity() {
    const snapshot = activity.map(item => ({ ...item }));
    historyTail = historyTail.then(() => api.storage.local.set({ billyActivity: snapshot }))
      .then(() => { historyError = null; }, () => { historyError = 'Could not save activity history.'; })
      .then(broadcast);
    broadcast();
    return historyTail;
  }
  function updateActivity(generation, status, origin) {
    const item = activity.find(item => item.id === generation.activityId);
    if (!item) return; // Clearing history must not resurrect an in-flight entry.
    item.status = status;
    if (origin) item.origin = origin;
    void saveActivity();
  }
  function abort(message) {
    epoch++;
    error = message;
    if (pending) { const approval = pending; pending = null; clearTimeout(approval.timer); approval.reject(new Error(message)); }
    broadcast();
  }
  const check = (generation) => {
    if (generation.epoch !== epoch) throw new Error('Operation canceled; submit a new request.');
    if (Date.now() >= generation.expiresAt) throw new Error('Operation deadline expired; submit a new request.');
  };
  async function existingGroup() {
    if (groupId === null) return null;
    try {
      const group = await api.tabGroups.get(groupId);
      // Keep the persisted group when upgrading from the original name.
      if (group.title === 'Codex' || group.title === 'Billy') {
        if (group.title !== 'Billy' || group.color !== 'yellow') {
          await api.tabGroups.update(group.id, { title: 'Billy', color: 'yellow' });
        }
        return group;
      }
    } catch { /* A closed group must never be replaced with an unrelated group. */ }
    groupId = null;
    await api.storage.local.remove('codexGroupId');
    return null;
  }
  async function managedTab(id) {
    if (!Number.isInteger(id)) throw new Error('tabId must be an integer.');
    const group = await existingGroup();
    const tab = await api.tabs.get(id);
    if (!group || tab.groupId !== group.id) throw new Error('Tab is outside the managed Billy group.');
    return tab;
  }
  async function createTab(generation) {
    const group = await existingGroup();
    check(generation);
    const tab = await api.tabs.create({ url: 'about:blank', active: true, ...(group ? { windowId: group.windowId } : {}) });
    try {
      check(generation);
      const id = await api.tabs.group(group ? { tabIds: [tab.id], groupId: group.id } : { tabIds: [tab.id] });
      check(generation);
      await api.tabGroups.update(id, { title: 'Billy', color: 'yellow' });
      groupId = id;
      await api.storage.local.set({ codexGroupId: id });
      check(generation);
      return { tabId: tab.id, url: 'about:blank' };
    } catch (failure) { await api.tabs.remove(tab.id).catch(() => {}); throw failure; }
  }
  async function approve(origin, tool, tabId, generation) {
    check(generation);
    const allowed = generation.allowUnsafeBrowsing || grants.has(origin);
    updateActivity(generation, allowed ? 'running' : 'awaiting approval', origin);
    if (allowed) return;
    try {
      await new Promise((resolve, reject) => {
        const id = crypto.randomUUID();
        const timer = setTimeout(() => abort('Site approval timed out or request deadline expired.'), Math.min(120000, Math.max(0, generation.expiresAt - Date.now())));
        pending = { id, origin, tool, tabId, resolve, reject, timer };
        broadcast();
        void api.windows.create({ url: api.runtime.getURL('panel.html?view=approval'), type: 'popup', width: 420, height: 720, focused: true }).then(window => {
          if (pending?.id === id) approvalWindowId = window.id;
          else void api.windows.remove(window.id).catch(() => {});
        }).catch(() => {
          if (pending?.id === id) { error = 'Could not open approval window. Use the Billy side panel.'; broadcast(); }
        });
      });
    } finally {
      const id = approvalWindowId;
      approvalWindowId = null;
      if (id !== null) await api.windows.remove(id).catch(() => {});
    }
    check(generation);
  }
  async function unchanged(tabId, url, generation) {
    check(generation);
    const tab = await managedTab(tabId);
    check(generation);
    if (tab.url !== url || (tab.pendingUrl && tab.pendingUrl !== url)) throw new Error('Page navigated during operation; request approval for the current page.');
    return tab;
  }
  async function perform(tool, args, generation) {
    await ready;
    check(generation);
    if (tool === 'tabs_create') return createTab(generation);
    if (tool === 'tabs_context') {
      const group = await existingGroup();
      check(generation);
      const tabs = group ? await api.tabs.query({ groupId: group.id }) : [];
      check(generation);
      if (!tabs.length && args.createIfEmpty === true) return { tabs: [await createTab(generation)] };
      return { tabs: tabs.map(tab => ({ tabId: tab.id, url: publicURL(tab.url), active: tab.active })) };
    }
    const tab = await managedTab(args.tabId);
    if (tool === 'navigate') {
      const origin = originOf(args.url);
      await approve(origin, tool, tab.id, generation);
      await managedTab(tab.id);
      check(generation);
      await api.tabs.update(tab.id, { url: args.url });
      check(generation);
      const current = await managedTab(tab.id);
      check(generation);
      return { tabId: tab.id, url: publicURL(current.url), requestedURL: publicURL(args.url), status: current.status,
        note: 'Navigation started. Read the page separately; redirected origins require their own approval.' };
    }
    const url = tab.url;
    const origin = originOf(url);
    await approve(origin, tool, tab.id, generation);
    await unchanged(tab.id, url, generation);
    if (tool === 'debug_capture') {
      const durationMs = args.durationMs ?? 2000;
      if (!Number.isInteger(durationMs) || durationMs < 100 || durationMs > 5000) throw new Error('durationMs must be an integer from 100 to 5000.');
      const target = { tabId: tab.id };
      const events = [];
      const contexts = new Set();
      const requests = new Set();
      let attached = false;
      let changed = false;
      let truncated = false;
      const listener = (source, method, params) => {
        if (source.tabId !== tab.id) return;
        if (method === 'Network.requestWillBeSent' && params.type === 'Document') changed = true;
        if (method === 'Runtime.executionContextCreated' && params.context?.origin === origin) contexts.add(params.context.id);
        if (method === 'Runtime.executionContextDestroyed') contexts.delete(params.executionContextId);
        if (method === 'Runtime.executionContextsCleared') contexts.clear();
        if (method === 'Runtime.consoleAPICalled' && !contexts.has(params.executionContextId)) return;
        if (method === 'Runtime.exceptionThrown' && !contexts.has(params.exceptionDetails?.executionContextId)) return;
        if (method === 'Network.requestWillBeSent') {
          try { if (originOf(params.documentURL) !== origin) return; } catch { return; }
          if (requests.size < 100) requests.add(params.requestId);
        }
        if (['Network.responseReceived', 'Network.loadingFailed'].includes(method) && !requests.has(params.requestId)) return;
        let event;
        if (method === 'Runtime.consoleAPICalled') event = { type: 'console', level: params.type,
          text: (params.args || []).map(arg => String(arg.value ?? arg.description ?? arg.type)).join(' ').slice(0, 2000) };
        if (method === 'Runtime.exceptionThrown') event = { type: 'exception', text: String(params.exceptionDetails?.exception?.description || params.exceptionDetails?.text || '').slice(0, 2000) };
        if (method === 'Network.requestWillBeSent') event = { type: 'request', method: params.request.method, url: publicURL(params.request.url), requestId: params.requestId };
        if (method === 'Network.responseReceived') event = { type: 'response', status: params.response.status, url: publicURL(params.response.url), requestId: params.requestId };
        if (method === 'Network.loadingFailed') event = { type: 'network_error', error: String(params.errorText).slice(0, 500), requestId: params.requestId };
        if (event) { if (events.length < 100) events.push(event); else truncated = true; }
      };
      try {
        await api.debugger.attach(target, '1.3'); attached = true;
        await unchanged(tab.id, url, generation);
        api.debugger.onEvent.addListener(listener);
        await api.debugger.sendCommand(target, 'Runtime.enable');
        await api.debugger.sendCommand(target, 'Network.enable');
        await new Promise(resolve => setTimeout(resolve, Math.min(durationMs, Math.max(0, generation.expiresAt - Date.now()))));
        await unchanged(tab.id, url, generation);
        if (changed) throw new Error('Page navigated during capture; observations discarded.');
      } finally {
        api.debugger.onEvent.removeListener(listener);
        if (attached) await api.debugger.detach(target).catch(() => {});
      }
      await unchanged(tab.id, url, generation);
      return { events, truncated, durationMs, note: 'Bounded capture, not a historical network log. No request bodies, response bodies, cookies, or headers are collected.' };
    }
    if (tool === 'screenshot') {
      const target = { tabId: tab.id };
      let attached = false;
      let data;
      try {
        await api.debugger.attach(target, '1.3'); attached = true;
        await unchanged(tab.id, url, generation);
        const capture = await api.debugger.sendCommand(target, 'Page.captureScreenshot', { format: 'jpeg', quality: 60, captureBeyondViewport: false });
        await unchanged(tab.id, url, generation);
        if (typeof capture.data !== 'string' || capture.data.length > 900000) throw new Error('Screenshot exceeds transport limit; reduce the viewport size.');
        data = capture.data;
      } finally { if (attached) await api.debugger.detach(target).catch(() => {}); }
      await unchanged(tab.id, url, generation);
      return { mimeType: 'image/jpeg', data };
    }
    check(generation);
    if (['click', 'fill', 'key'].includes(tool)) {
      await api.tabs.update(tab.id, { active: true });
      const preparation = await api.scripting.executeScript({ target: { tabId: tab.id }, world: 'ISOLATED', func: pageOperation, args: [tool, args, url, generation.expiresAt, 'prepare'] });
      if (!preparation[0] || preparation[0].error || preparation[0].result === undefined) throw new Error(preparation[0]?.error?.message || 'Could not prepare page action.');
      await unchanged(tab.id, url, generation);
    }
    const results = await api.scripting.executeScript({ target: { tabId: tab.id }, world: 'ISOLATED', func: pageOperation, args: [tool, args, url, generation.expiresAt, 'execute'] });
    check(generation);
    if (['read_page', 'inspect_dom', 'computed_styles'].includes(tool)) await unchanged(tab.id, url, generation);
    if (!results[0] || results[0].error || results[0].result === undefined) throw new Error(results[0]?.error?.message || 'Page operation failed.');
    return results[0].result;
  }
  function request(message) {
    if (!message || !['string', 'number'].includes(typeof message.id) || !TOOLS.has(message.tool) || !Number.isFinite(message.expiresAt) || (message.args !== undefined && (!message.args || typeof message.args !== 'object' || Array.isArray(message.args)))) return Promise.resolve({ id: message?.id ?? null, error: { message: 'Invalid tool request.' } });
    if (message.allowUnsafeBrowsing !== undefined && typeof message.allowUnsafeBrowsing !== 'boolean') return Promise.resolve({ id: message.id, error: { message: 'Invalid tool request.' } });
    if (count >= MAX_PENDING) return Promise.resolve({ id: message.id, error: { message: 'Operation queue is full.' } });
    count++;
    const generation = { epoch, expiresAt: message.expiresAt, allowUnsafeBrowsing: message.allowUnsafeBrowsing === true };
    const result = tail.then(async () => {
      await ready;
      generation.activityId = crypto.randomUUID();
      activity.push({ id: generation.activityId, time: Date.now(), tool: message.tool, status: 'running', origin: null });
      activity = activity.slice(-100);
      void saveActivity();
      return perform(message.tool, message.args || {}, generation);
    }).then(result => {
      updateActivity(generation, 'completed');
      return { id: message.id, result };
    }, failure => {
      updateActivity(generation, 'failed');
      error = failure.message; broadcast();
      return { id: message.id, error: { message: failure.message } };
    }).finally(() => count--);
    tail = result.then(() => {});
    return result;
  }
  function connect() {
    if (!port) {
      error = null;
      const connection = api.runtime.connectNative(HOST);
      port = connection;
      connection.onMessage.addListener(message => {
        void request(message).then(response => { if (port === connection) { try { connection.postMessage(response); } catch { port = null; abort('Native host disconnected.'); } } });
      });
      connection.onDisconnect.addListener(() => {
        if (port === connection) { port = null; abort(api.runtime.lastError?.message || 'Native host disconnected.'); }
      });
    }
  }
  async function handlePanel(message, sender) {
    const fromPanel = sender.url === api.runtime.getURL('panel.html') && !sender.tab;
    const fromPopup = sender.url === api.runtime.getURL('panel.html?view=approval');
    if (sender.id !== api.runtime.id || (!fromPanel && !fromPopup)) throw new Error('Only Billy approval views may control approvals.');
    await ready;
    if (message.type === 'state') return state();
    if (message.type === 'connect') {
      await api.storage.local.set({ autoConnectDisabled: false });
      connect();
    } else if (message.type === 'disconnect') {
      await api.storage.local.set({ autoConnectDisabled: true });
      const connection = port;
      port = null;
      abort('Disconnected by user.');
      connection?.disconnect();
    } else if (message.type === 'decision') {
      if (!pending || pending.id !== message.id) throw new Error('This approval is no longer pending.');
      if (!['once', 'always', 'deny'].includes(message.decision)) throw new Error('Invalid approval decision.');
      if (message.decision === 'deny') abort('Site access denied.');
      else {
        const approval = pending;
        if (message.decision === 'always') {
          const updated = new Set(grants).add(approval.origin);
          await api.storage.local.set({ codexOrigins: [...updated] });
          if (pending !== approval) {
            await api.storage.local.set({ codexOrigins: [...grants] });
            throw new Error('Approval expired while saving.');
          }
          grants = updated;
        }
        pending = null; clearTimeout(approval.timer); error = null; approval.resolve();
      }
    } else if (message.type === 'clearHistory') {
      activity = [];
      await saveActivity();
    } else if (message.type === 'revoke') {
      grants.delete(message.origin);
      abort('Site permission revoked; queued operations canceled.');
      await api.storage.local.set({ codexOrigins: [...grants] });
    } else throw new Error('Unknown panel message.');
    broadcast();
    return state();
  }
  function panel(message, sender) {
    const result = panelTail.then(() => handlePanel(message, sender));
    panelTail = result.catch(() => {});
    return result;
  }
  function start() {
    const result = panelTail.then(async () => {
      await ready;
      const saved = await api.storage.local.get('autoConnectDisabled');
      if (!saved.autoConnectDisabled) connect();
      broadcast();
    }).catch(failure => { error = failure.message; broadcast(); });
    panelTail = result;
    return result;
  }
  function windowClosed(id) {
    if (id !== approvalWindowId) return;
    approvalWindowId = null;
    abort('Approval window closed; request canceled.');
  }
  return { request, panel, state, ready, start, windowClosed };
}

if (typeof chrome !== 'undefined') {
  const controller = createController(chrome);
  chrome.windows.onRemoved.addListener(controller.windowClosed);
  chrome.runtime.onStartup.addListener(() => { void controller.start(); });
  chrome.runtime.onInstalled.addListener(() => { void controller.start(); });
  void controller.start();
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.type === 'stateChanged') return false;
    void controller.panel(message, sender).then(respond, failure => respond({ error: failure.message }));
    return true;
  });
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
}
