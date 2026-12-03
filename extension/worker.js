import { postResponse } from './transport.js';
import { pageOperation } from './page.js';
import { TOOLS, registry } from './registry.js';
import { createScheduler } from './scheduler.js';
import { createDebugger, observeDebugger } from './capture.js';
import { instrumentationOperation } from './instrumentation.js';

const HOST = 'com.oxmonty.codex_chrome';
const MAX_PENDING = 20;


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
  const scheduler = createScheduler();
  const debuggerSessions = createDebugger(api);
  const operations = new Map();
  const approvals = [];
  const observations = new Map();
  let settings = { permissions: { timeout: 120, popup_retries: 3, retry_delay_ms: 1000 }, browser: { max_pending: 20, group_name: 'Billy', group_color: 'yellow' }, capture: { max_duration_ms: 5000, max_events: 1000 }, screenshot: { quality: 60 }, tools: { disabled: [] }, history: { enabled: false, retention_seconds: 60 } };
  let unsafeBrowsing = false;
  const historyStopped = new Set();
  const managedGroupNames = new Set(['Codex', 'Billy']);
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
  const state = () => ({ connected: port !== null, pending: pending ? { id: pending.id, origin: pending.origin, tool: pending.tool, tabId: pending.tabId } : null, grants: [...grants].sort(), error, activity: activity.map(item => ({ ...item })), historyError, unsafeBrowsing, observations: observations.size, recordings: [...observations.values()].filter(session => session.recording).map(session => ({ id: session.id, tabId: session.tabId, kind: session.recording })) });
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
    for (const approval of [...approvals]) settleApproval(approval, new Error(message));
    for (const session of observations.values()) void cleanupObservation(session);
    observations.clear();
    broadcast();
  }
  const check = (generation) => {
    if (generation.cancelled || generation.epoch !== epoch) throw new Error('Operation canceled; submit a new request.');
    if (Date.now() >= generation.expiresAt) throw new Error('Operation deadline expired; submit a new request.');
  };
  async function existingGroup() {
    if (groupId === null) return null;
    try {
      const group = await api.tabGroups.get(groupId);
      // Keep the persisted group when upgrading from the original name.
      if (managedGroupNames.has(group.title)) {
        if (group.title !== settings.browser.group_name || group.color !== settings.browser.group_color) {
          await api.tabGroups.update(group.id, { title: settings.browser.group_name, color: settings.browser.group_color });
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
      await api.tabGroups.update(id, { title: settings.browser.group_name, color: settings.browser.group_color });
      groupId = id;
      await api.storage.local.set({ codexGroupId: id });
      check(generation);
      return { tabId: tab.id, url: 'about:blank' };
    } catch (failure) { await api.tabs.remove(tab.id).catch(() => {}); throw failure; }
  }
  async function openApproval(approval, attempt = 0) {
    if (pending !== approval || approval.closed) return;
    try {
      const window = await api.windows.create({ url: api.runtime.getURL('panel.html?view=approval'), type: 'popup', width: 420, height: 720, focused: true });
      if (pending === approval && !approval.closed) approvalWindowId = window.id;
      else await api.windows.remove(window.id).catch(() => {});
    } catch {
      if (pending !== approval) return;
      error = 'Could not open approval window. Use the Billy side panel.'; broadcast();
      if (attempt + 1 < settings.permissions.popup_retries) {
        approval.retry = setTimeout(() => { void openApproval(approval, attempt + 1); }, settings.permissions.retry_delay_ms);
      }
    }
  }
  function nextApproval() {
    pending = approvals[0] || null;
    broadcast();
    if (pending) void openApproval(pending);
  }
  function settleApproval(approval, failure) {
    const index = approvals.indexOf(approval);
    if (index < 0) return;
    approvals.splice(index, 1);
    clearTimeout(approval.retry);
    for (const waiter of approval.waiters) {
      clearTimeout(waiter.timer);
      if (failure) waiter.reject(failure); else waiter.resolve();
    }
    if (pending === approval) {
      const windowId = approvalWindowId; approvalWindowId = null;
      if (windowId !== null) void api.windows.remove(windowId).catch(() => {});
      nextApproval();
    }
  }
  async function approve(origin, tool, tabId, generation) {
    check(generation);
    generation.origin = origin;
    const allowed = generation.allowUnsafeBrowsing || grants.has(origin);
    updateActivity(generation, allowed ? 'running' : 'awaiting approval', origin);
    if (allowed) return;
    await new Promise((resolve, reject) => {
      let approval = approvals.find(item => item.origin === origin);
      if (!approval) {
        approval = { id: crypto.randomUUID(), origin, tool, tabId, waiters: [] };
        approvals.push(approval);
      }
      const waiter = { resolve, reject, generation };
      waiter.timer = setTimeout(() => {
        approval.waiters = approval.waiters.filter(item => item !== waiter);
        reject(Object.assign(new Error('Site approval timed out or request deadline expired.'), { code: 'PERMISSION_TIMEOUT' }));
        if (!approval.waiters.length) settleApproval(approval);
      }, Math.min(settings.permissions.timeout * 1000, Math.max(0, generation.expiresAt - Date.now())));
      approval.waiters.push(waiter);
      if (!pending) nextApproval();
    });
    check(generation);
  }
  async function cleanupObservation(session) {
    clearTimeout(session.timer); clearTimeout(session.stopTimer);
    await session.debugger?.stop();
    try { await api.scripting.executeScript({ target: { tabId: session.tabId }, world: 'ISOLATED', func: instrumentationOperation, args: ['stop_observation', { observationId: session.id }, session.url, Date.now() + 1000] }); } catch { /* Navigated documents have already lost their isolated state. */ }
  }
  function checkExpectedOrigin(tab, generation) {
    if (generation.expectedOrigin && originOf(tab.url) !== generation.expectedOrigin) throw Object.assign(new Error('Workflow origin no longer matches.'), { code: 'PAGE_CHANGED' });
  }
  async function unchanged(tabId, url, generation) {
    check(generation);
    const tab = await managedTab(tabId);
    checkExpectedOrigin(tab, generation);
    check(generation);
    if (tab.url !== url || (tab.pendingUrl && tab.pendingUrl !== url)) throw new Error('Page navigated during operation; request approval for the current page.');
    return tab;
  }
  async function captureFrame(tabId, url, generation, clip) {
    const release = await debuggerSessions.acquire(tabId);
    try {
      await unchanged(tabId, url, generation);
      const capture = await api.debugger.sendCommand({ tabId }, 'Page.captureScreenshot', { format: 'jpeg', quality: settings.screenshot.quality, captureBeyondViewport: false, ...(clip ? { clip: { ...clip, scale: 1 } } : {}) });
      await unchanged(tabId, url, generation);
      if (typeof capture.data !== 'string' || capture.data.length > 250000) throw Object.assign(new Error('Capture frame exceeds transport limit.'), { code: 'CAPTURE_LIMIT_EXCEEDED' });
      return { timestamp: Date.now(), mimeType: 'image/jpeg', data: capture.data };
    } finally { await release(); }
  }
  async function startHistory(tab, origin, generation) {
    if (!settings.history.enabled || historyStopped.has(tab.id) || [...observations.values()].some(session => session.tabId === tab.id && session.recording === 'history')) return;
    const recording = await observeDebugger(api, debuggerSessions, tab.id, origin, ['console', 'network'], settings.capture.max_events, settings.history.retention_seconds * 1000);
    let id;
    try {
      await unchanged(tab.id, tab.url, generation);
      const results = await api.scripting.executeScript({ target: { tabId: tab.id }, world: 'ISOLATED', func: instrumentationOperation, args: ['start_observation', { history: true, retentionMs: settings.history.retention_seconds * 1000, streams: ['dom', 'interaction'], durationMs: 60000 }, tab.url, generation.expiresAt] });
      id = results[0]?.result?.observationId;
      await unchanged(tab.id, tab.url, generation);
      if (!id) throw new Error('Could not start browser history.');
      observations.set(id, { id, tabId: tab.id, origin, url: tab.url, debugger: recording, recording: 'history', automatic: true });
      broadcast();
    } catch (failure) {
      if (id) await cleanupObservation({ id, tabId: tab.id, url: tab.url, debugger: recording });
      else await recording.stop();
      throw failure;
    }
  }
  async function waitForLoad(tabId, generation) {
    while (true) {
      check(generation);
      const current = await managedTab(tabId);
      if (current.status === 'complete' && !current.pendingUrl) return;
      await new Promise(resolve => setTimeout(resolve, Math.min(100, Math.max(0, generation.expiresAt - Date.now()))));
    }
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
    if (tool === 'read_article' && args.url !== undefined) {
      originOf(args.url);
      if (settings.tools.disabled.includes('navigate') || args.tabId === undefined && settings.tools.disabled.includes('tabs_create')) throw Object.assign(new Error('Article URL retrieval requires navigation and, without tabId, tab creation.'), { code: 'PERMISSION_DENIED' });
      const tabId = args.tabId ?? (await createTab(generation)).tabId;
      await perform('navigate', { tabId, url: args.url }, generation);
      await waitForLoad(tabId, generation);
      const { url: requestedUrl, ...extraction } = args;
      return { ...await perform('read_article', { ...extraction, tabId }, generation), tabId, requestedUrl: publicURL(requestedUrl) };
    }
    if (args.observationId && observations.has(args.observationId)) {
      const session = observations.get(args.observationId);
      args = { ...args, tabId: session.tabId };
      const current = await managedTab(session.tabId);
      if (current.url !== session.url) { observations.delete(args.observationId); await cleanupObservation(session); throw new Error('Page navigated during observation.'); }
    }
    const tab = await managedTab(args.tabId);
    checkExpectedOrigin(tab, generation);
    if (tool === 'navigate') {
      const origin = originOf(args.url);
      await approve(origin, tool, tab.id, generation);
      checkExpectedOrigin(await managedTab(tab.id), generation);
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
    if (!['start_observation', 'record_workflow', 'stop_observation', 'stop_workflow'].includes(tool)) await startHistory(tab, origin, generation);
    if (tool === 'debug_capture') {
      const durationMs = args.durationMs ?? Math.min(2000, settings.capture.max_duration_ms);
      if (!Number.isInteger(durationMs) || durationMs < 100 || durationMs > settings.capture.max_duration_ms) throw new Error('durationMs must be an integer from 100 to 5000.');
      const target = { tabId: tab.id };
      const events = [];
      const contexts = new Set();
      const requests = new Set();
      let release;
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
        if (event) { if (events.length < Math.min(100, settings.capture.max_events)) events.push(event); else truncated = true; }
      };
      try {
        release = await debuggerSessions.acquire(tab.id);
        await unchanged(tab.id, url, generation);
        api.debugger.onEvent.addListener(listener);
        await api.debugger.sendCommand(target, 'Runtime.enable');
        await api.debugger.sendCommand(target, 'Network.enable');
        await new Promise(resolve => setTimeout(resolve, Math.min(durationMs, Math.max(0, generation.expiresAt - Date.now()))));
        await unchanged(tab.id, url, generation);
        if (changed) throw new Error('Page navigated during capture; observations discarded.');
      } finally {
        api.debugger.onEvent.removeListener(listener);
        if (release) await release();
      }
      await unchanged(tab.id, url, generation);
      return { events, truncated, durationMs, note: 'Bounded capture, not a historical network log. No request bodies, response bodies, cookies, or headers are collected.' };
    }
    if (tool === 'screenshot') {
      const target = { tabId: tab.id };
      let release;
      let data;
      try {
        release = await debuggerSessions.acquire(tab.id);
        await unchanged(tab.id, url, generation);
        const capture = await api.debugger.sendCommand(target, 'Page.captureScreenshot', { format: 'jpeg', quality: settings.screenshot.quality, captureBeyondViewport: false });
        await unchanged(tab.id, url, generation);
        if (typeof capture.data !== 'string' || capture.data.length > 900000) throw new Error('Screenshot exceeds transport limit; reduce the viewport size.');
        data = capture.data;
      } finally { if (release) await release(); }
      await unchanged(tab.id, url, generation);
      return { mimeType: 'image/jpeg', data };
    }
    if (['read_article', 'extract_component', 'capture_animation', 'start_observation', 'get_observation', 'stop_observation', 'get_browser_history', 'record_workflow', 'stop_workflow'].includes(tool)) {
      if (['capture_animation', 'start_observation', 'record_workflow'].includes(tool)) {
        const maxDuration = tool === 'record_workflow' ? 300000 : args.history ? 60000 : settings.capture.max_duration_ms;
        if (args.durationMs !== undefined && (!Number.isInteger(args.durationMs) || args.durationMs > maxDuration) || args.maxEvents !== undefined && (!Number.isInteger(args.maxEvents) || args.maxEvents > settings.capture.max_events)) throw Object.assign(new Error('Capture exceeds configured duration or event limits.'), { code: 'CAPTURE_LIMIT_EXCEEDED' });
        args = { durationMs: tool === 'record_workflow' ? 60000 : maxDuration, maxEvents: settings.capture.max_events, ...args };
      }
      const debuggerObservation = ['start_observation', 'record_workflow'].includes(tool) && (args.streams || []).some(stream => ['console', 'network'].includes(stream)) ? await observeDebugger(api, debuggerSessions, tab.id, origin, args.streams, settings.capture.max_events, args.history ? settings.history.retention_seconds * 1000 : null) : null;
      let results;
      const frames = [];
      let framesTruncated = false;
      const captureFrames = tool === 'capture_animation' && (args.capture || []).includes('frames');
      let frameLease;
      if (tool === 'read_article') {
        await api.scripting.executeScript({ target: { tabId: tab.id }, world: 'ISOLATED', files: ['vendor/Readability.js'] });
        await unchanged(tab.id, url, generation);
      }
      try {
      if (captureFrames) { frameLease = await debuggerSessions.acquire(tab.id); frames.push(await captureFrame(tab.id, url, generation)); }
      const operation = api.scripting.executeScript({ target: { tabId: tab.id }, world: 'ISOLATED', func: instrumentationOperation, args: [tool, args, url, generation.expiresAt] });
      let finished = false, sampleTimer, wakeSampler, samplingError;
      const sampling = captureFrames ? (async () => {
        try {
          for (let index = 0; index < 8; index++) {
            await new Promise(resolve => { wakeSampler = resolve; sampleTimer = setTimeout(resolve, Math.max(50, Math.floor(args.durationMs / 9))); });
            if (finished) break;
            const frame = await captureFrame(tab.id, url, generation);
            // Reserve room for the final frame within the bounded native response.
            if (frames.reduce((bytes, item) => bytes + item.data.length, 0) + frame.data.length > 750000) { framesTruncated = true; break; }
            frames.push(frame);
          }
        } catch (failure) { samplingError = failure; }
      })() : null;
      try { results = await operation; }
      finally { finished = true; clearTimeout(sampleTimer); wakeSampler?.(); await sampling; }
      if (samplingError) throw samplingError;
      await unchanged(tab.id, url, generation);
      if (!results[0] || results[0].error || results[0].result === undefined) throw new Error(results[0]?.error?.message || 'Instrumentation failed.');
      const result = results[0].result;
      if (tool === 'read_article' && args.fallback && result.status !== 'complete') {
        if (settings.tools.disabled.includes('navigate')) throw Object.assign(new Error('Article fallback requires navigation, which is disabled.'), { code: 'PERMISSION_DENIED' });
        const title = value => String(value || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
        for (const candidate of [...new Set(result.alternativeUrls || [])].filter(candidate => candidate !== url).slice(0, 3)) {
          originOf(candidate);
          await perform('navigate', { tabId: tab.id, url: candidate }, generation);
          await waitForLoad(tab.id, generation);
          const alternative = await perform('read_article', { ...args, selector: undefined, fallback: false }, generation);
          if (title(result.title) && title(alternative.title) === title(result.title) && alternative.status === 'complete') {
            return { ...alternative, originalUrl: result.originalUrl, sourceType: 'publisher_alternative', paywallDetectedOnOriginal: result.paywallDetectedOnOriginal,
              warnings: [...alternative.warnings, 'Selected a page linked by the original publisher with the same title; review attribution.'] };
          }
        }
        result.warnings.push('No matching complete publisher-linked alternative was found. Use your subscription or another authorised source. The tab may now show the last attempted alternative.');
      }
      if (captureFrames) {
        frames.push(await captureFrame(tab.id, url, generation));
        result.frames = frames;
        result.framesTruncated = framesTruncated;
        result.warnings = [...(result.warnings || []), 'Visual frames are bounded samples with capture timestamps, not a frame-perfect video.', ...(framesTruncated ? ['Intermediate visual frames stopped at the transport budget.'] : [])];
      }
      if (tool === 'extract_component' && args.includeScreenshot && result.rect) result.screenshot = await captureFrame(tab.id, url, generation, result.rect);
      if (result.observationId && ['start_observation', 'record_workflow'].includes(tool)) {
        const session = { id: result.observationId, tabId: tab.id, origin, url, debugger: debuggerObservation, recording: tool === 'record_workflow' ? 'workflow' : args.history ? 'history' : null };
        if (!args.history) session.stopTimer = setTimeout(() => { void session.debugger?.stop(); }, Math.min(300000, args.durationMs || 5000));
        if (!args.history) session.timer = setTimeout(() => { observations.delete(result.observationId); void cleanupObservation(session); }, (args.durationMs || 5000) + 60000);
        observations.set(result.observationId, session);
      }
      const session = observations.get(args.observationId) || (tool === 'get_browser_history' ? [...observations.values()].find(item => item.tabId === tab.id && item.recording === 'history') : null);
      if (session?.debugger) {
        const captured = session.debugger.read();
        if (captured.changed) { observations.delete(args.observationId); await cleanupObservation(session); throw new Error('Page navigated during capture; observations discarded.'); }
        result.events = [...(result.events || []), ...captured.events.filter(event => tool !== 'get_browser_history' || event.timestamp >= Date.now() - Math.min(60, args.lastSeconds || 30) * 1000 && (!args.streams || args.streams.includes(event.stream)))].sort((a, b) => a.timestamp - b.timestamp);
        result.truncated ||= captured.truncated;
        if (tool === 'get_browser_history' && args.clear) session.debugger.clear();
      }
      if (['stop_observation', 'stop_workflow'].includes(tool)) { observations.delete(args.observationId); if (session) { clearTimeout(session.timer); clearTimeout(session.stopTimer); await session.debugger?.stop(); } }
      return result;
      } catch (failure) {
        const id = results?.[0]?.result?.observationId;
        if (id && ['start_observation', 'record_workflow'].includes(tool)) { observations.delete(id); await cleanupObservation({ id, tabId: tab.id, url, debugger: debuggerObservation }); }
        else await debuggerObservation?.stop();
        throw failure;
      } finally { await frameLease?.(); }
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
    if (message?.protocolVersion !== undefined && message.protocolVersion !== 1) return Promise.resolve({ id: message.id, error: { code: 'PROTOCOL_MISMATCH', message: 'Incompatible protocol version.' } });
    if (message?.type === 'cancel') {
      const operation = operations.get(message.id);
      if (operation) operation.cancelled = true;
      for (const approval of [...approvals]) {
        for (const waiter of [...approval.waiters]) if (waiter.generation === operation) {
          clearTimeout(waiter.timer); waiter.reject(new Error('Operation canceled.'));
          approval.waiters = approval.waiters.filter(item => item !== waiter);
        }
        if (!approval.waiters.length) settleApproval(approval);
      }
      return Promise.resolve({ id: message.id, result: { cancelled: Boolean(operation) } });
    }
    if (message?.config) {
      for (const [section, keys] of Object.entries({ permissions: { timeout: [1, 120], popup_retries: [1, 5], retry_delay_ms: [0, 10000] }, browser: { max_pending: [1, 100] }, capture: { max_duration_ms: [100, 5000], max_events: [1, 1000] }, screenshot: { quality: [1, 100] } })) {
        for (const [key, [min, max]] of Object.entries(keys)) {
          const value = message.config[section]?.[key];
          if (Number.isFinite(value)) settings[section][key] = Math.max(min, Math.min(max, value));
        }
      }
      const groupName = message.config.browser?.group_name;
      if (typeof groupName === 'string' && groupName.trim() && groupName.length <= 50) { settings.browser.group_name = groupName; managedGroupNames.add(groupName); }
      const groupColor = message.config.browser?.group_color;
      if (['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'].includes(groupColor)) settings.browser.group_color = groupColor;
      const concurrency = message.config.scheduler?.max_concurrent_tabs;
      if (Number.isInteger(concurrency)) scheduler.configure(Math.max(1, Math.min(16, concurrency)));
      if (typeof message.config.history?.enabled === 'boolean') settings.history.enabled = message.config.history.enabled;
      if (Number.isInteger(message.config.history?.retention_seconds)) settings.history.retention_seconds = Math.max(1, Math.min(60, message.config.history.retention_seconds));
      if (!settings.history.enabled) for (const [id, session] of observations) if (session.recording === 'history' && session.automatic) { observations.delete(id); void cleanupObservation(session); }
      if (Array.isArray(message.config.tools?.disabled)) settings.tools.disabled = message.config.tools.disabled;
    }
    if (message?.type === 'hello') return Promise.resolve({ id: message.id, result: { protocolVersion: 1, capabilities: [...TOOLS].filter(tool => !settings.tools.disabled.includes(tool)) } });
    if (message?.expectedOrigin !== undefined) {
      try { if (originOf(message.expectedOrigin) !== message.expectedOrigin) throw new Error(); } catch { return Promise.resolve({ id: message.id, error: { code: 'INVALID_ARGUMENT', message: 'expectedOrigin must be an exact HTTP(S) origin.' } }); }
    }
    if (operations.has(message?.id)) return Promise.resolve({ id: message.id, error: { code: 'INVALID_ARGUMENT', message: 'Request ID is already active.' } });
    if (settings.tools.disabled.includes(message?.tool)) return Promise.resolve({ id: message.id, error: { code: 'UNKNOWN_TOOL', message: 'Tool disabled by configuration.' } });
    if (message?.tool && !TOOLS.has(message.tool)) return Promise.resolve({ id: message.id ?? null, error: { code: 'UNKNOWN_TOOL', message: 'Unknown tool.' } });
    if (!message || !['string', 'number'].includes(typeof message.id) || !TOOLS.has(message.tool) || !Number.isFinite(message.expiresAt) || (message.args !== undefined && (!message.args || typeof message.args !== 'object' || Array.isArray(message.args)))) return Promise.resolve({ id: message?.id ?? null, error: { message: 'Invalid tool request.' } });
    if (message.allowUnsafeBrowsing !== undefined && typeof message.allowUnsafeBrowsing !== 'boolean') return Promise.resolve({ id: message.id, error: { message: 'Invalid tool request.' } });
    if (count >= Math.min(MAX_PENDING, settings.browser.max_pending)) return Promise.resolve({ id: message.id, error: { message: 'Operation queue is full.' } });
    count++;
    const generation = { epoch, expectedOrigin: message.expectedOrigin, expiresAt: message.expiresAt, allowUnsafeBrowsing: message.allowUnsafeBrowsing === true };
    operations.set(message.id, generation);
    unsafeBrowsing = generation.allowUnsafeBrowsing;
    const result = scheduler.run({ tabId: message.args?.tabId ?? observations.get(message.args?.observationId)?.tabId ?? 'global', mode: message.tool === 'read_page' || message.tool === 'read_article' && message.args?.fallback ? 'write' : registry.tools[message.tool]?.mode || 'write', foreground: ['tabs_create', 'click', 'fill', 'key', 'capture_animation'].includes(message.tool) || message.tool === 'read_article' && (message.args?.fallback === true || message.args?.url !== undefined) }, async () => {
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
      return { id: message.id, error: { code: failure.code || (/^(INVALID_ARGUMENT|PERMISSION_DENIED|PERMISSION_TIMEOUT|PAGE_CHANGED|REQUEST_TIMEOUT|REQUEST_CANCELLED|CAPTURE_LIMIT_EXCEEDED|ARTICLE_PAYWALLED|ARTICLE_INCOMPLETE):/.exec(failure.message)?.[1]) || (/denied/i.test(failure.message) ? 'PERMISSION_DENIED' : /deadline|timed out/i.test(failure.message) ? 'REQUEST_TIMEOUT' : /cancel/i.test(failure.message) ? 'REQUEST_CANCELLED' : /navigated|changed/i.test(failure.message) ? 'PAGE_CHANGED' : 'INTERNAL_ERROR'), message: failure.message } };
    }).finally(() => { count--; operations.delete(message.id); });
    return result;
  }
  function connect() {
    if (!port) {
      error = null;
      const connection = api.runtime.connectNative(HOST);
      port = connection;
      connection.onMessage.addListener(message => {
        void request(message).then(response => { if (port === connection) { try { postResponse(connection, response); } catch { port = null; abort('Native host disconnected.'); } } });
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
      if (message.decision === 'deny') settleApproval(pending, new Error('Site access denied.'));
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
        error = null; settleApproval(approval);
      }
    } else if (message.type === 'startRecording') {
      if (!['workflow', 'history'].includes(message.kind)) throw new Error('Unknown recording kind.');
      const tabs = await api.tabs.query({ active: true, currentWindow: true });
      const tab = await managedTab(tabs[0]?.id);
      historyStopped.delete(tab.id);
      const tool = message.kind === 'workflow' ? 'record_workflow' : 'start_observation';
      void request({ id: crypto.randomUUID(), tool, expiresAt: Date.now() + 120000, args: { tabId: tab.id, streams: ['interaction', 'dom', 'console', 'network'], ...(message.kind === 'history' ? { history: true, durationMs: 60000 } : {}) } }).then(response => { if (response.error) error = response.error.message; broadcast(); });
    } else if (message.type === 'stopRecording') {
      const session = observations.get(message.id);
      if (session?.recording === 'history') historyStopped.add(session.tabId);
      if (!session?.recording) throw new Error('Recording is no longer active.');
      void request({ id: crypto.randomUUID(), tool: session.recording === 'workflow' ? 'stop_workflow' : 'stop_observation', expiresAt: Date.now() + 120000, args: { observationId: session.id } }).then(async response => {
        if (response.error) throw new Error(response.error.message);
        if (session.recording === 'workflow' && response.result.workflow) await api.downloads.download({ url: 'data:application/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(response.result.workflow, null, 2)), filename: 'billy-workflow.json', saveAs: true });
        broadcast();
      }).catch(failure => { error = failure.message; broadcast(); });
    } else if (message.type === 'reopenApproval') {
      if (pending) { pending.closed = false; await openApproval(pending); }
    } else if (message.type === 'clearHistory') {
      activity = [];
      await saveActivity();
    } else if (message.type === 'revoke') {
      grants.delete(message.origin);
      for (const operation of operations.values()) if (operation.origin === message.origin) operation.cancelled = true;
      for (const approval of [...approvals]) if (approval.origin === message.origin) settleApproval(approval, new Error('Site permission revoked; operation canceled.'));
      for (const [id, session] of observations) if (session.origin === message.origin) { observations.delete(id); void cleanupObservation(session); }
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
    if (pending) { pending.closed = true; settleApproval(pending, new Error('Approval window closed; request canceled.')); }
  }
  api.tabs.onUpdated?.addListener((tabId, changes) => {
    if (!changes.url && changes.status !== 'loading') return;
    for (const [id, session] of observations) if (session.tabId === tabId) { observations.delete(id); void cleanupObservation(session); }
  });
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
