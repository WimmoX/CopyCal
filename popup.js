const DEFAULTS = {
  source: '', dest: '', exclude: '', limit: 1, ahead: 5, delay: 1000, dryRun: true, skipRecurring: false, slow: false, stripGuests: true, stripReminders: true, verbose: false, copyTasks: true, copyOoo: true, copyFocus: true, copyWorkloc: true, testMode: false,
};
const $ = id => document.getElementById(id);

async function loadSettings() {
  const s = await chrome.storage.sync.get(DEFAULTS);
  for (const k of ['source', 'dest', 'exclude', 'limit', 'ahead', 'delay']) $(k).value = s[k];
  for (const k of ['dryRun', 'skipRecurring', 'slow', 'stripGuests', 'stripReminders', 'verbose', 'copyTasks', 'copyOoo', 'copyFocus', 'copyWorkloc', 'testMode']) $(k).checked = s[k];
}

function readSettings() {
  return {
    source: $('source').value.trim(),
    dest: $('dest').value.trim(),
    exclude: $('exclude').value,
    limit: Math.max(0, Math.floor(Number($('limit').value) || 0)),
    ahead: Math.min(12, Math.max(0, Math.floor(Number($('ahead').value) || 0))),
    delay: Math.max(300, Number($('delay').value) || DEFAULTS.delay),
    dryRun: $('dryRun').checked,
    skipRecurring: $('skipRecurring').checked,
    slow: $('slow').checked,
    stripGuests: $('stripGuests').checked,
    stripReminders: $('stripReminders').checked,
    verbose: $('verbose').checked,
    copyTasks: $('copyTasks').checked,
    copyOoo: $('copyOoo').checked,
    copyFocus: $('copyFocus').checked,
    copyWorkloc: $('copyWorkloc').checked,
    testMode: $('testMode').checked,
  };
}

async function calendarTab() {
  // Opened as its own window from the summary card: the Calendar tab comes in the URL.
  const tabId = Number(new URLSearchParams(location.search).get('tab'));
  const [tab] = tabId ? [await chrome.tabs.get(tabId).catch(() => null)] : await chrome.tabs.query({ active: true, currentWindow: true });
  return tab?.url?.startsWith('https://calendar.google.com/') ? tab : null;
}

function renderLog({ log = [], running = false }) {
  $('log').textContent = log.join('\n');
  $('log').scrollTop = $('log').scrollHeight;
  $('start').disabled = running;
}

$('start').addEventListener('click', async () => {
  const cfg = readSettings();
  await chrome.storage.sync.set(cfg);
  $('status').textContent = '';
  if (!cfg.source || !cfg.dest) return void ($('status').textContent = 'Vul bron en doel in.');
  const tab = await calendarTab();
  if (!tab) return void ($('status').textContent = 'Open eerst Google Calendar in dit tabblad.');
  await chrome.storage.local.set({ log: ['Starten…'], running: false });
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
    await chrome.tabs.sendMessage(tab.id, { type: 'start', cfg });
    // Out of the way while it runs; the summary card in Calendar reports the result.
    window.close();
  } catch (e) {
    $('status').textContent = `Fout bij starten: ${e.message}`;
  }
});

$('stop').addEventListener('click', async () => {
  const tab = await calendarTab();
  if (tab) chrome.tabs.sendMessage(tab.id, { type: 'stop' }).catch(() => {});
});

$('copyLog').addEventListener('click', async () => {
  await navigator.clipboard.writeText($('log').textContent);
  $('copyLog').textContent = 'Gekopieerd ✓';
  setTimeout(() => { $('copyLog').textContent = 'Kopieer log'; }, 1500);
});

for (const k of Object.keys(DEFAULTS)) $(k).addEventListener('change', () => chrome.storage.sync.set(readSettings()));
chrome.storage.onChanged.addListener((_, area) => {
  if (area === 'local') chrome.storage.local.get(['log', 'running']).then(renderLog);
});

async function loadCalendars() {
  const tab = await calendarTab();
  if (!tab) return;
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
    const { names = [], calIds = [] } = await chrome.tabs.sendMessage(tab.id, { type: 'listCalendars' });
    const fill = (select, values, hint) => select.append(...(values.length
      ? values.map(v => Object.assign(document.createElement('option'), { value: v, textContent: v }))
      : [Object.assign(document.createElement('option'), { disabled: true, textContent: hint })]));
    fill($('sourcePick'), calIds, 'Geen events in beeld: kies een week met afspraken');
    fill($('destPick'), names, 'Klap eerst de zijbalk uit voor de agenda\'s');
  } catch {
    // No list available; typing the name still works.
  }
}

for (const pick of [$('sourcePick'), $('destPick')]) {
  pick.addEventListener('change', () => {
    if (!pick.value) return;
    $(pick.dataset.for).value = pick.value;
    pick.value = '';
    chrome.storage.sync.set(readSettings());
  });
}

$('version').textContent = `v${chrome.runtime.getManifest().version}`;
loadSettings();
loadCalendars();
chrome.storage.local.get(['log', 'running']).then(renderLog);
