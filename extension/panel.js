const approvalView = new URLSearchParams(location.search).get('view') === 'approval';
if (approvalView) {
  document.title = 'Billy — site approval';
  document.body.classList.add('approval-view');
}
const byId = id => document.getElementById(id);
let current = {connected: false, pending: null, grants: [], error: null};
let busy = false;

const labels = {
  tabs_context: 'List managed tabs', tabs_create: 'Create a tab',
  navigate: 'Navigate to this site', read_page: 'Read this page',
  click: 'Click an element', fill: 'Fill a field', key: 'Press a key',
  screenshot: 'Capture this tab', inspect_dom: 'Inspect page HTML', computed_styles: 'Read computed styles', debug_capture: 'Capture console and network activity',
};

function render(state) {
  current = state;
  byId('status').textContent = state.connected ? 'Connected to Billy bridge' : 'Disconnected';
  byId('status').classList.toggle('connected', state.connected);
  byId('connect').textContent = state.connected ? 'Disconnect' : 'Connect';
  byId('unsafe').hidden = !state.unsafeBrowsing;
  byId('error').textContent = state.error || '';
  byId('error').hidden = !state.error;
  byId('request').hidden = !state.pending;
  byId('idle').hidden = Boolean(state.pending);
  if (state.pending) {
    byId('action').textContent = labels[state.pending.tool] || state.pending.tool;
    byId('origin').textContent = state.pending.origin;
  }
  byId('recordings').replaceChildren();
  for (const recording of state.recordings || []) {
    const item = document.createElement('li');
    item.textContent = `${recording.kind} · tab ${recording.tabId} `;
    const stop = document.createElement('button');
    stop.textContent = recording.kind === 'workflow' ? 'Stop and export' : 'Stop';
    stop.addEventListener('click', () => send({ type: 'stopRecording', id: recording.id }));
    item.append(stop); byId('recordings').append(item);
  }
  byId('activity-list').replaceChildren();
  for (const entry of [...(state.activity || [])].reverse()) {
    const item = document.createElement('li');
    const time = document.createElement('time');
    time.dateTime = new Date(entry.time).toISOString();
    time.textContent = new Date(entry.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    time.title = new Date(entry.time).toLocaleString();
    const description = document.createElement('span');
    description.textContent = `${labels[entry.tool] || entry.tool}${entry.origin ? ' · ' + entry.origin : ''}`;
    const status = document.createElement('span');
    status.className = 'activity-status';
    status.textContent = entry.status;
    item.append(time, description, status);
    byId('activity-list').append(item);
  }
  byId('no-activity').hidden = Boolean(state.activity?.length);
  byId('history-error').textContent = state.historyError || '';
  byId('history-error').hidden = !state.historyError;
  byId('grants').replaceChildren();
  for (const origin of state.grants || []) {
    const item = document.createElement('li');
    const label = document.createElement('span');
    label.textContent = origin;
    label.dir = 'ltr';
    const revoke = document.createElement('button');
    revoke.className = 'small';
    revoke.textContent = 'Revoke';
    revoke.setAttribute('aria-label', `Revoke permission for ${origin}`);
    revoke.addEventListener('click', () => send({type: 'revoke', origin}));
    item.append(label, revoke);
    byId('grants').append(item);
  }
  byId('no-grants').hidden = Boolean(state.grants?.length);
  document.querySelectorAll('button').forEach(button => {button.disabled = busy;});
}

async function send(message) {
  if (busy) return;
  busy = true;
  render(current);
  try {
    const state = await chrome.runtime.sendMessage(message);
    if (!state || typeof state.connected !== 'boolean') {
      throw new Error(state?.error || 'The extension did not return its connection state.');
    }
    current = state;
  } catch (error) {
    current = {...current, error: error.message};
  } finally {
    busy = false;
    render(current);
  }
}

for (const kind of ['history', 'workflow']) byId(`record-${kind}`).addEventListener('click', () => send({type: 'startRecording', kind}));
byId('reopen').addEventListener('click', () => send({type: 'reopenApproval'}));
byId('clear-history').addEventListener('click', () => send({type: 'clearHistory'}));
byId('connect').addEventListener('click', () => send({type: current.connected ? 'disconnect' : 'connect'}));
for (const decision of ['once', 'always', 'deny']) {
  byId(decision).addEventListener('click', () => {
    if (current.pending) send({type: 'decision', id: current.pending.id, decision});
  });
}
chrome.runtime.onMessage.addListener(message => {
  if (message.type === 'stateChanged' && message.state) render(message.state);
});
send({type: 'state'});
