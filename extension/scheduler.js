export function createScheduler(limit = 5) {
  const queued = [];
  const active = new Set();
  function drain() {
    for (let i = 0; i < queued.length;) {
      const item = queued[i];
      const conflicts = other => item.tabId === other.tabId && (item.mode !== 'read' || other.mode !== 'read') || item.foreground && other.foreground;
      if (active.size >= limit || [...active, ...queued.slice(0, i)].some(conflicts)) { i++; continue; }
      queued.splice(i, 1); active.add(item);
      Promise.resolve().then(item.run).then(item.resolve, item.reject).finally(() => { active.delete(item); drain(); });
    }
  }
  return {
    configure(value) { limit = value; drain(); },
    run(options, run) { return new Promise((resolve, reject) => { queued.push({ ...options, run, resolve, reject }); drain(); }); },
  };
}
