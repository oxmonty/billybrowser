export function createDebugger(api) {
  const sessions = new Map();
  api.debugger.onDetach?.addListener(source => { if (!sessions.get(source.tabId)?.detaching) sessions.delete(source.tabId); });
  return {
    async acquire(tabId) {
      let session = sessions.get(tabId);
      if (session?.detaching) { await session.detaching; return this.acquire(tabId); }
      if (!session) {
        session = { consumers: 0, ready: api.debugger.attach({ tabId }, '1.3') };
        sessions.set(tabId, session);
      }
      session.consumers++;
      try { await session.ready; } catch (error) { sessions.delete(tabId); throw error; }
      let released = false;
      return async () => {
        if (released) return;
        released = true;
        if (--session.consumers === 0 && sessions.get(tabId) === session) {
          session.detaching = api.debugger.detach({ tabId }).catch(() => {});
          await session.detaching;
          if (sessions.get(tabId) === session) sessions.delete(tabId);
        }
      };
    },
  };
}

export async function observeDebugger(api, debuggerSessions, tabId, origin, streams, limit = 1000, retentionMs = null) {
  const release = await debuggerSessions.acquire(tabId);
  const events = [];
  const contexts = new Set();
  const requests = new Set();
  let truncated = false;
  let changed = false;
  const listener = (source, method, params) => {
    if (source.tabId !== tabId) return;
    if (method === 'Network.requestWillBeSent' && params.type === 'Document') { changed = true; events.length = 0; }
    if (changed) return;
    if (method === 'Runtime.executionContextCreated' && params.context?.origin === origin) contexts.add(params.context.id);
    if (method === 'Runtime.executionContextDestroyed') contexts.delete(params.executionContextId);
    if (method === 'Runtime.executionContextsCleared') contexts.clear();
    let event;
    if (streams.includes('console') && method === 'Runtime.consoleAPICalled' && contexts.has(params.executionContextId)) event = { stream: 'console', type: params.type, argumentTypes: (params.args || []).map(arg => arg.type).slice(0, 20) };
    if (streams.includes('console') && method === 'Runtime.exceptionThrown' && contexts.has(params.exceptionDetails?.executionContextId)) event = { stream: 'console', type: 'exception' };
    if (streams.includes('network') && method === 'Network.requestWillBeSent') {
      try {
        if (new URL(params.documentURL).origin !== origin) return;
        const url = new URL(params.request.url); url.search = ''; url.hash = ''; url.username = ''; url.password = '';
        if (retentionMs && requests.size >= limit) requests.delete(requests.values().next().value);
        if (requests.size < limit) requests.add(params.requestId);
        event = { stream: 'network', type: 'request', method: params.request.method, origin: url.origin, requestId: params.requestId };
      } catch { return; }
    }
    if (streams.includes('network') && requests.has(params.requestId)) {
      if (method === 'Network.responseReceived') event = { stream: 'network', type: 'response', status: params.response.status, requestId: params.requestId };
      if (method === 'Network.loadingFailed') event = { stream: 'network', type: 'failure', requestId: params.requestId };
      if (['Network.loadingFinished', 'Network.loadingFailed'].includes(method)) requests.delete(params.requestId);
    }
    if (event) {
      if (retentionMs) { while (events.length && events[0].timestamp < Date.now() - retentionMs) events.shift(); if (events.length >= limit) { events.shift(); truncated = true; } }
      if (events.length < limit) events.push({ ...event, timestamp: Date.now() }); else truncated = true;
    }
  };
  const detached = source => { if (source.tabId === tabId) { changed = true; events.length = 0; } };
  api.debugger.onDetach?.addListener(detached);
  api.debugger.onEvent.addListener(listener);
  try {
    await api.debugger.sendCommand({ tabId }, 'Runtime.enable');
    await api.debugger.sendCommand({ tabId }, 'Network.enable');
  } catch (error) { api.debugger.onEvent.removeListener(listener); api.debugger.onDetach?.removeListener(detached); await release(); throw error; }
  let stopped = false;
  return {
    read() { return { events: events.filter(event => !retentionMs || event.timestamp >= Date.now() - retentionMs), truncated, changed }; },
    clear() { events.length = 0; truncated = false; },
    async stop() { if (stopped) return; stopped = true; api.debugger.onEvent.removeListener(listener); api.debugger.onDetach?.removeListener(detached); await release(); },
  };
}
