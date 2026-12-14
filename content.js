// CopyCal: copies events in the current Google Calendar view by driving the UI
// (event popup > Options > Copy to <calendar> > Save). Labels cover EN and NL.
(() => {
  const VERSION = chrome.runtime.getManifest().version;
  if (window.__copycal === VERSION) return;
  window.__copycal = VERSION;

  const RE = {
    options: /^(options|more options|opties|meer opties)$/i,
    copyTo: /^(copy to|kopi[eë]ren naar|kopieer naar)\b/i,
    save: /^(save|opslaan)$/i,
    edit: /^(edit|edit event|bewerken|afspraak bewerken)$/i,
    del: /^(delete|delete event|verwijderen|afspraak verwijderen)$/i,
    dontSend: /^(don't send|do not send|niet verzenden|niet versturen)$/i,
    close: /^(close|sluiten)$/i,
    next: /^(volgende|next) (dag|week|periode|day|week|period)$/i,
    prev: /^(vorige|previous) (dag|week|periode|day|week|period)$/i,
    remove: /^(remove|verwijder|verwijderen)\b/i,
    // Recurrence line in the event popup, e.g. "Weekly on Monday" / "Wekelijks op maandag".
    recurring: /^(daily|weekly|monthly|annually|yearly|every|dagelijks|wekelijks|maandelijks|jaarlijks|elke|iedere|om de)\b/i,
    noRepeat: /(does ?n[o']t repeat|niet herhaal|herhaalt niet|niet herhalen|geen herhaling|eenmalig)/i,
    create: /^(create|maken)$/i,
    event: /^(event|afspraak)$/i,
    descLabel: /^(description|beschrijving):?$/i,
    // Lines after the description in a task popup (icon ligatures and the task list row).
    descEnd: /^(list_alt|event|event_available|lock|task list:?|takenlijst:?)$/i,
  };
  // aria-labels of the full event editor (Dutch / English).
  const FIELD = {
    title: ['Titel', 'Title'],
    startDate: ['Startdatum', 'Start date'],
    startTime: ['Begintijd', 'Start time'],
    endTime: ['Eindtijd', 'End time'],
    endDate: ['Einddatum', 'End date'],
    allDay: ['Hele dag', 'All day'],
    desc: ['Omschrijving', 'Description'],
    calendar: ['Agenda', 'Calendar'],
    showAs: ['Tonen als', 'Show as'],
    location: ['Locatie toevoegen', 'Locatie', 'Add location', 'Location'],
  };
  const field = (names, sel = 'input') =>
    [...document.querySelectorAll(names.map(n => `${sel}[aria-label="${n}"]`).join(', '))].find(visible);

  let running = false;
  let slow = false;
  let stopRequested = false;
  let logLines = [];

  class Fatal extends Error {}
  class NotInMenu extends Fatal {}

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const norm = s => (s || '').replace(/\s+/g, ' ').trim();
  const label = el => norm(el.getAttribute('aria-label') || el.innerText);
  const visible = el => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';

  // Badge bottom-left, only while running: progress, the time left and the emergency brake. Hidden when idle.
  // A '{eta}' in the state becomes "· ~123 sec", counting down (digits have a fixed width).
  document.getElementById('copycal-badge')?.remove();
  const badge = document.createElement('div');
  badge.id = 'copycal-badge';
  badge.style.cssText = 'position:fixed;left:8px;bottom:8px;z-index:2147483647;display:none;cursor:pointer;max-width:460px;' +
    'font:13px system-ui,sans-serif;font-variant-numeric:tabular-nums;padding:4px 10px;border-radius:8px;' +
    'background:#202124;color:#fff;border:1px solid #f28b82;opacity:.95';
  const badgeMain = Object.assign(document.createElement('div'), { style: 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap' });
  const badgeHint = Object.assign(document.createElement('div'), { style: 'font-size:11px;color:#9aa0a6', textContent: 'Druk op Esc (of klik hier) om te stoppen' });
  badge.append(badgeMain, badgeHint);
  let badgeState = '';
  let etaEnd = null;
  const etaText = () => {
    if (!etaEnd) return '';
    return `· ~${Math.max(0, Math.ceil((etaEnd - Date.now()) / 1000))} sec`;
  };
  const renderBadge = () => {
    badgeMain.textContent = `⏹ CopyCal · ${badgeState.replace('{eta}', etaText())}`.replace(/ {2,}/g, ' ').replace(/^(⏹ CopyCal) · · /, '$1 · ');
  };
  const setBadge = state => {
    badgeState = state;
    if (!state) etaEnd = null;
    badge.style.display = state ? '' : 'none';
    renderBadge();
  };
  setInterval(() => { if (badgeState) renderBadge(); }, 1000);
  setBadge('');
  document.body.appendChild(badge);

  // Emergency brake: the red badge or a real (trusted) Escape key press; the macro's own Escape presses are synthetic.
  function emergencyStop() {
    if (!running || stopRequested) return;
    stopRequested = true;
    setBadge('stoppen…');
    log('🛑 Noodrem: stopt zo snel mogelijk, niets meer opslaan');
  }
  badge.addEventListener('click', e => { e.stopPropagation(); emergencyStop(); }, true);
  window.addEventListener('keydown', e => { if (e.isTrusted && e.key === 'Escape') emergencyStop(); }, true);

  // A minimised window or background tab gets throttled and stops rendering popups: pause until visible.
  async function whileHidden() {
    if (!document.hidden) return;
    log('⏸️ Venster geminimaliseerd of tabblad op de achtergrond: CopyCal wacht tot het weer zichtbaar is');
    while (document.hidden && !stopRequested) await sleep(500);
    if (!stopRequested) log('▶️ Weer zichtbaar, verder');
  }

  // Test mode (off by default): the page may start a run and the log is mirrored to the console,
  // so a browser-automation session can test without the extension popup.
  let testMode = false;
  chrome.storage.sync.get({ testMode: false }).then(s => { testMode = s.testMode; });
  chrome.storage.onChanged.addListener((ch, area) => { if (area === 'sync' && ch.testMode) testMode = ch.testMode.newValue; });

  function log(line) {
    logLines.push(line);
    // Room for a long run (many periods ahead); the popup's "Kopieer log" must have it all.
    if (logLines.length > 5000) logLines = [logLines[0], '… (begin van het log ingekort)', ...logLines.slice(-4998)];
    chrome.storage.local.set({ log: logLines });
    if (testMode) console.info(`[CopyCal] ${line}`);
  }

  async function waitFor(fn, timeout = 8000, interval = 150) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const v = fn();
      if (v) return v;
      await sleep(interval);
    }
    return null;
  }

  function realClick(el) {
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const r = el.getBoundingClientRect();
    const opts = { bubbles: true, cancelable: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
    el.dispatchEvent(new PointerEvent('pointerdown', opts));
    el.dispatchEvent(new MouseEvent('mousedown', opts));
    el.dispatchEvent(new PointerEvent('pointerup', opts));
    el.dispatchEvent(new MouseEvent('mouseup', opts));
    el.click();
  }

  const findIn = (root, re, sel = 'button, [role="button"], [role="menuitem"]') =>
    [...root.querySelectorAll(sel)].find(el => visible(el) && re.test(label(el)));
  const bubble = () => [...document.querySelectorAll('[role="dialog"]')].filter(visible).pop();
  const menuItems = () =>
    [...document.querySelectorAll('[role="menuitem"], [role="menuitemradio"], [role="option"]')].filter(visible);
  // For the diagnostic log: the decoded id as far as it is readable, else the raw attribute.
  function rawIdOf(eventId) {
    try {
      const txt = atob(eventId.replace(/-/g, '+').replace(/_/g, '/'));
      if (/^[\x20-\x7e]+$/.test(txt)) return txt.slice(0, 80);
    } catch {}
    return `(raw) ${eventId.slice(0, 40)}`;
  }

  const chipById = id => [...document.querySelectorAll(`[data-eventid="${CSS.escape(id)}"]`)].find(visible);

  // The source's own event id (first part of data-eventid). It goes into the copy's marker line, so any
  // browser can reopen the original after it moved out of view. Not for tasks and working locations.
  function srcIdOf(eventId) {
    if (/^(_WL_|tasks_|ttb_)/.test(eventId)) return null;
    try {
      const id = atob(eventId.replace(/-/g, '+').replace(/_/g, '/')).split(' ')[0];
      return /^[a-z0-9_]+$/i.test(id) ? id : null;
    } catch {
      return null;
    }
  }

  // Short or long dates from the editor or a chip: "30 nov 2026", "3 december 2026", "Nov 30, 2026".
  const MONTH_START = ['jan', 'feb', 'm(?:rt|ar|aa)', 'apr', 'm(?:ei|ay)', 'jun', 'jul', 'aug', 'sep', 'o(?:kt|ct)', 'nov', 'dec'];
  function parseDate(s) {
    const y = s.match(/\b(\d{4})\b/)?.[1];
    const d = s.replace(/\b\d{4}\b/, '').match(/\b(\d{1,2})\b/)?.[1];
    const m = MONTH_START.findIndex(p => new RegExp(`\\b${p}`, 'i').test(s));
    return y && d && m >= 0 ? new Date(+y, m, +d) : null;
  }
  // Calendar's data-datekey: ((year - 1970) << 9) | (month << 5) | day.
  const dateKeyOf = date => (date ? ((date.getFullYear() - 1970) << 9) | ((date.getMonth() + 1) << 5) | date.getDate() : null);

  // data-eventid looks like base64("<eventId> <calendarId>"); returns the calendar part, or null if it isn't.
  function calIdOf(eventId) {
    // Working locations: "_WL_<start>__<end>__<base64 calendar id>__<id>".
    if (eventId.startsWith('_WL_')) {
      try { return atob(eventId.split('__')[2].replace(/-/g, '+').replace(/_/g, '/')).toLowerCase(); } catch { return null; }
    }
    try {
      const parts = atob(eventId.replace(/-/g, '+').replace(/_/g, '/')).split(' ');
      if (parts.length < 2 || !/^[\x20-\x7e]+$/.test(parts[1])) return null;
      // Google abbreviates common calendar domains.
      return parts[1].toLowerCase().replace(/@m$/, '@gmail.com').replace(/@g$/, '@group.calendar.google.com');
    } catch {
      return null;
    }
  }

  // Recurring instances carry their start in the event id: "<id>_20261026T073000Z" or "<id>_20261026" (all day).
  function instanceStart(eventId) {
    try {
      const first = atob(eventId.replace(/-/g, '+').replace(/_/g, '/')).split(' ')[0];
      const m = first.match(/_(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})\d{2}Z)?$/);
      if (!m) return null;
      return m[4]
        ? { date: new Date(Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5])), allDay: false }
        : { date: new Date(+m[1], m[2] - 1, +m[3]), allDay: true };
    } catch {
      return null;
    }
  }

  const MONTHS = [
    ['januari', 'january'], ['februari', 'february'], ['maart', 'march'], ['april', 'april'],
    ['mei', 'may'], ['juni', 'june'], ['juli', 'july'], ['augustus', 'august'],
    ['september', 'september'], ['oktober', 'october'], ['november', 'november'], ['december', 'december'],
  ];

  // Fallback: the start from the popup's date line ("Maandag, 2 november⋅08:30 – 10:00" /
  // "Monday, November 2⋅8:30 – 10:00am"). The year comes from the view date in the URL (/r/week/2026/11/2).
  function startFromWhen(when) {
    // A multi-day timed event has no "⋅": its times sit next to the dates ("21 dec, 09:00 – 23 dec, 17:00").
    const [datePart, timePart = when.includes('⋅') ? '' : when] = when.toLowerCase().split('⋅');
    const month = MONTHS.findIndex(names => names.some(n => datePart.includes(n)));
    const day = Number(datePart.match(/\b(\d{1,2})\b/)?.[1]);
    if (month < 0 || !day) return null;
    const u = location.pathname.match(/\/(\d{4})\/(\d{1,2})\/(\d{1,2})/);
    const view = u ? new Date(+u[1], u[2] - 1, +u[3]) : new Date();
    // Pick the year that puts the date closest to the view (handles weeks spanning New Year).
    const candidates = [-1, 0, 1].map(d => new Date(view.getFullYear() + d, month, day));
    const date = candidates.sort((a, b) => Math.abs(a - view) - Math.abs(b - view))[0];
    const t = [...timePart.matchAll(/(\d{1,2}):(\d{2})\s*(am|pm)?/g)];
    if (!t.length) return { date, allDay: true };
    const to24 = (h, suffix) => (suffix === 'pm' && h < 12 ? h + 12 : suffix === 'am' && h === 12 ? 0 : h);
    // In "8:30 – 10:00am" only the end carries am/pm; a start that would fall after the end is in the morning.
    let hour = to24(Number(t[0][1]), t[0][3] || t[1]?.[3]);
    if (!t[0][3] && t[1] && hour > to24(Number(t[1][1]), t[1][3])) hour -= 12;
    date.setHours(hour, Number(t[0][2]));
    return { date, allDay: false };
  }

  // The end from the popup's date line, for events that span days: "21 – 29 december 2026" (all day,
  // inclusive), "28 december 2026 – 3 januari 2027", "December 21 – 29, 2026", or with times next to the dates.
  // Null when the line has no end date of its own (a single day, possibly with "⋅09:00 – 10:00").
  function endFromWhen(when, start) {
    const parts = when.toLowerCase().split('⋅')[0].split(/\s[–-]\s/);
    if (parts.length < 2) return null;
    const right = parts[parts.length - 1];
    const time = right.match(/(\d{1,2}):(\d{2})\s*(am|pm)?/);
    const plain = right.replace(/\d{1,2}:\d{2}\s*(am|pm)?/g, '');
    const day = Number(plain.match(/\b(\d{1,2})\b/)?.[1]);
    if (!day) return null;
    const findMonth = t => MONTHS.findIndex(names => names.some(n => t.includes(n)));
    let month = findMonth(plain);
    if (month < 0) month = findMonth(parts[0]);
    if (month < 0) month = start.date.getMonth();
    const year = Number(plain.match(/\b(\d{4})\b/)?.[1]) || start.date.getFullYear();
    const end = new Date(year, month, day);
    if (end < new Date(start.date.getFullYear(), start.date.getMonth(), start.date.getDate())) end.setFullYear(year + 1);
    if (time) {
      const h = Number(time[1]);
      end.setHours(time[3] === 'pm' && h < 12 ? h + 12 : time[3] === 'am' && h === 12 ? 0 : h, Number(time[2]));
    }
    return end;
  }

  function visibleEventIds() {
    const ids = new Set();
    for (const el of document.querySelectorAll('[data-eventid]')) {
      if (visible(el)) ids.add(el.getAttribute('data-eventid'));
    }
    return [...ids];
  }

  async function closeBubble() {
    const d = bubble();
    if (!d) return;
    const btn = findIn(d, RE.close);
    if (btn) realClick(btn);
    else document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
    await waitFor(() => !bubble(), 3000);
  }

  let opened = 0; // popups opened, for the scan estimate
  async function openBubble(id) {
    await whileHidden();
    await closeBubble();
    const chip = chipById(id);
    if (!chip) return null;
    opened++;
    realClick(chip);
    const d = await waitFor(() => { const b = bubble(); return b && norm(b.innerText) ? b : null; }, 5000);
    // The buttons render before the content; without the heading readBubble would take "Close" as the title.
    if (d) await waitFor(() => d.querySelector('[role="heading"]'), 3000);
    if (d) await sleep(300);
    return d;
  }

  // Title + date + start time. Not the end: a task with only a start ("⋅09:00") gets an end on the copy,
  // and ", Afwezig" / ", Out of office" after the times is not on the copy either.
  const keyOf = (title, when) => `${title}|${when.replace(/(⋅[^,]*),.*$/, '$1').replace(/\s*–.*$/, '')}`.toLowerCase();

  function readBubble(d, cfg) {
    const lines = d.innerText.split('\n').map(norm).filter(Boolean);
    const heading = d.querySelector('[role="heading"]');
    const title = heading ? norm(heading.innerText) : lines[0];
    const when = lines[lines.indexOf(title) + 1] || '';
    const isDest = lines.some(l => l.toLowerCase() === cfg.dest.toLowerCase());
    const recurring = RE.recurring.test(lines[lines.indexOf(title) + 2] || '');
    const ai = lines.findIndex(l => /^(beschikbaarheid|availability):?$/i.test(l));
    const free = ai >= 0 && /^(vrij|free|beschikbaar|available)$/i.test(lines[ai + 1] || '');
    const di = lines.findIndex(l => RE.descLabel.test(l));
    const descLines = di < 0 ? [] : lines.slice(di + 1);
    const desc = descLines.slice(0, Math.max(0, descLines.findIndex(l => RE.descEnd.test(l)))).join('\n');
    const buttons = [...new Set([...d.querySelectorAll('button, [role="button"]')].filter(visible).map(label).filter(Boolean))];
    return { title, when, isDest, recurring, desc, free, lines: lines.slice(0, 8), buttons: buttons.slice(0, 12),
      key: keyOf(title, when) };
  }

  async function pickCopyTo(dest) {
    const d = dest.toLowerCase();
    const direct = await waitFor(
      () => menuItems().find(el => RE.copyTo.test(label(el)) && label(el).toLowerCase().includes(d)), 2500);
    if (direct) return direct;
    // Fallback: a generic "Copy to" item that opens a submenu of calendars.
    const sub = menuItems().find(el => RE.copyTo.test(label(el)));
    if (!sub) return null;
    realClick(sub);
    return waitFor(() => menuItems().find(el => label(el).toLowerCase() === d), 2500);
  }

  async function stripGuests() {
    for (let i = 0; i < 200; i++) {
      const btn = [...document.querySelectorAll('[data-email]')]
        .filter(visible)
        .map(el => findIn(el, RE.remove))
        .find(Boolean);
      if (!btn) return;
      realClick(btn);
      await sleep(250);
    }
  }

  // Removes every notification row in the editor ("Melding verwijderen"; the close icon as language-independent fallback).
  async function stripReminders() {
    const list = () => document.querySelector('ul[aria-label="Meldingen"], ul[aria-label="Notifications"]');
    let n = 0;
    for (; n < 20; n++) {
      const btn = [...(list()?.querySelectorAll('li button') || [])].filter(visible)
        .find(b => /^(melding verwijderen|remove notification)$/i.test(b.getAttribute('aria-label') || '') || norm(b.innerText) === 'close');
      if (!btn) break;
      realClick(btn);
      await sleep(250);
    }
    if (n) log(`  🔕 ${n} herinnering${n > 1 ? 'en' : ''} verwijderd`);
  }

  // Handles follow-up questions after Save ("Send invitations?", "Save without video conference?")
  // until the editor is closed. A question without a recognised button runs into the timeout.
  async function confirmSave(timeout = 10000) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      await sleep(300);
      const dialogs = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].filter(visible);
      for (const d of dialogs) {
        const btn = findIn(d, RE.dontSend) || findIn(d, RE.save);
        if (btn) {
          log(`  ↳ melding "${norm(d.querySelector('h1, h2, [role="heading"]')?.innerText || d.innerText).slice(0, 60)}"`);
          await step(btn, 'bevestigen');
          break;
        }
      }
      if (!findIn(document, RE.save)) return true;
    }
    return false;
  }

  // Click with a visible trace: in slow mode the target gets a red outline first, so you can follow along.
  async function step(el, what) {
    await whileHidden();
    log(`  → ${what}: "${label(el).slice(0, 60)}"`);
    if (slow) {
      const old = el.style.outline;
      el.style.outline = '3px solid red';
      await sleep(1500);
      el.style.outline = old;
    }
    realClick(el);
  }

  // A copy counts as done only when a chip with the same title shows up in the destination calendar.
  const findCopy = (title, destId) => [...document.querySelectorAll('[data-eventid]')]
    .find(el => visible(el) && calIdOf(el.getAttribute('data-eventid')) === destId && el.innerText.includes(title));
  const allEventIds = () => new Set([...document.querySelectorAll('[data-eventid]')].map(el => el.getAttribute('data-eventid')));
  // Right after saving, Google may show the new chip under a temporary id until the server answers,
  // so a chip that wasn't there before the copy also counts.
  async function verifyCopy(item, destId, before) {
    await backToPeriod();
    const title = item.copyTitle || item.title;
    const fresh = () => [...document.querySelectorAll('[data-eventid]')]
      .find(el => visible(el) && !before.has(el.getAttribute('data-eventid')) && el.innerText.includes(title));
    const found = await waitFor(() => findCopy(title, destId) || fresh(), 15000);
    if (!found) throw new Fatal('Opgeslagen, maar de kopie staat na 15 s niet in beeld. Gestopt; kijk waar hij is beland.');
    // The new copy's id for the local index, when it can be told apart from an older same-title copy.
    const id = fresh()?.getAttribute('data-eventid');
    return id && calIdOf(id) === destId ? id : null;
  }

  // The editor must show the original's day number and start time; a copied series once landed in 1983.
  // The editor lies on top of the (still rendered) calendar grid, so never search the whole page:
  // walk up from the Save button to the first container holding the editor's date and time fields.
  // When editing an existing event its own id is inside the editor; only other events mean the grid.
  function editorRoot(ownId = null) {
    const save = findIn(document, RE.save);
    for (let n = save?.parentElement; n && n !== document.body; n = n.parentElement) {
      const text = [...n.querySelectorAll('input, button, [role="button"], [role="combobox"]')]
        .map(el => norm(el.value ?? '') || label(el)).join(' | ');
      const others = [...n.querySelectorAll('[data-eventid]')].some(el => el.getAttribute('data-eventid') !== ownId);
      if (/\b(19|20)\d{2}\b/.test(text) && /\d{1,2}:\d{2}/.test(text) && !others) return n;
    }
    return null;
  }

  function editorMatches(when, ownId = null) {
    const [datePart, timePart = ''] = when.split('⋅');
    const day = datePart.match(/\b(\d{1,2})\b/)?.[1];
    const time = timePart.match(/(\d{1,2}):(\d{2})/);
    const root = editorRoot(ownId);
    if (!root) return { ok: false, dayOk: false, timeOk: false, noRoot: true };
    const text = [
      ...[...root.querySelectorAll('input')].map(i => i.value),
      ...[...root.querySelectorAll('button, [role="button"], [role="combobox"]')].map(label),
    ].join(' | ');
    const dayOk = !day || new RegExp(`\\b${day}\\b`).test(text);
    const timeOk = !time || text.includes(`${Number(time[1])}:${time[2]}`);
    return { ok: dayOk && timeOk, dayOk, timeOk };
  }

  // Types into an editor field; a field shown as a button turns into an input once clicked.
  async function typeInto(el, text, what, enter = true) {
    if (el.tagName !== 'INPUT') {
      await step(el, what);
      await sleep(300);
      const active = document.activeElement;
      el = active?.tagName === 'INPUT' ? active : el.querySelector('input') || el;
    }
    if (el.tagName !== 'INPUT') throw new Fatal(`Invoerveld voor ${what} niet gevonden. Niet opgeslagen.`);
    log(`  ✎ ${what}: "${el.value}" → "${text}"`);
    if (slow) await sleep(1000);
    el.focus();
    el.select();
    document.execCommand('insertText', false, text);
    // Enter commits a date/time; in the title field it would save the event.
    if (enter) el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
    el.blur();
    await sleep(500);
  }

  // Sets the location field (rooms aren't copied by "Copy to", so their name goes in as plain text).
  async function setLocation(loc) {
    const el = field(FIELD.location);
    if (!el) throw new Fatal('Locatieveld niet gevonden in de editor. Niet opgeslagen.');
    // The chip only shows the place name; "Copy to" keeps the full address after it, so leave that alone.
    if (norm(el.value) === norm(loc) || (loc && norm(el.value).startsWith(norm(loc)))) return;
    log(`  ✎ locatie: "${el.value}" → "${loc}"`);
    if (slow) await sleep(1000);
    el.focus();
    el.select();
    document.execCommand(loc ? 'insertText' : 'delete', false, loc);
    el.blur(); // no Enter: it could pick a suggestion or save
    await sleep(500);
  }

  // Option A: open the copy, Edit, put the source's location in, Save.
  async function updateLocation(item) {
    const d = await openBubble(item.id);
    if (!d) throw new Error('kopie opent niet');
    const edit = findIn(d, /^(bewerken|afspraak bewerken|edit|edit event)$/i);
    if (!edit) throw new Error('knop Bewerken niet gevonden');
    await step(edit, 'bewerken');
    if (!(await waitFor(() => field(FIELD.location), 6000))) throw new Fatal('Editor van de kopie opent niet.');
    await setLocation(item.loc);
    if (slow) await sleep(3000);
    if (stopRequested) throw new Fatal('Gestopt vóór opslaan; de editor staat nog open, sluit hem zonder op te slaan.');
    await step(findIn(document, RE.save), 'opslaan');
    if (!(await confirmSave())) throw new Fatal('Na opslaan een onbekende melding, of de editor sluit niet. Gestopt.');
    if (!(await waitFor(() => chipById(item.id) && chipInfo(item.id).loc === item.loc, 5000))) {
      log('  ⚠️ opgeslagen, maar de nieuwe locatie staat (nog) niet op het blokje');
    }
  }

  // Local memory (chrome.storage.local, this browser only, no event content): per original (by marker) the
  // description fingerprint, copy id and source id (src; ms: the copy's marker line carries it), so a
  // description check needn't open the copy; per day when the descriptions were last checked; and
  // destination events without a marker (foreign), so they aren't opened on every run.
  const DAY = 864e5;
  const store = {
    index: {},
    checked: {},
    foreign: {},
    timing: {},
    async load() {
      const s = await chrome.storage.local.get({ index: {}, checked: {}, foreign: {}, timing: {} });
      this.index = s.index;
      this.checked = s.checked;
      this.foreign = s.foreign;
      this.timing = s.timing;
    },
    async save() {
      const now = Date.now();
      for (const [k, v] of Object.entries(this.index)) if (now - v.t > 180 * DAY) delete this.index[k];
      for (const [k, t] of Object.entries(this.checked)) if (now - t > 30 * DAY) delete this.checked[k];
      for (const [k, t] of Object.entries(this.foreign)) if (now - t > 180 * DAY) delete this.foreign[k];
      await chrome.storage.local.set({ index: this.index, checked: this.checked, foreign: this.foreign, timing: this.timing });
    },
  };

  // Time estimate for the period in progress, shown once this run has done its first piece of work: seconds per
  // kind of work, this run's own average first; else the one kept on this computer from earlier runs (moving
  // average); else a starting guess.
  const TIMING0 = { copy: 10, replace: 15, move: 10, gone: 8, update: 8, open: 1.5, search: 4, lookup: 6 };
  let runTimes = {};
  const avgS = k => (runTimes[k] ? runTimes[k].sum / runTimes[k].n : store.timing[k] ?? TIMING0[k]);
  const measure = (k, ms) => {
    const t = ms / 1000;
    runTimes[k] = { sum: (runTimes[k]?.sum || 0) + t, n: (runTimes[k]?.n || 0) + 1 };
    store.timing[k] = store.timing[k] == null ? t : 0.7 * store.timing[k] + 0.3 * t;
  };
  const remember = (item, copyId) => {
    if (copyId) store.index[markerOf(item.id)] = { fp: fingerprintOf(item.desc), copy: copyId, src: srcIdOf(item.id), ms: true, t: Date.now() };
  };

  // One search word per source event (hash of its data-eventid, which survives moving it), so a later run
  // can find the copy through Calendar search after the original was moved or changed length.
  function markerOf(eventId) {
    let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (const c of eventId) {
      const k = c.charCodeAt(0);
      h1 = Math.imul(h1 ^ k, 2654435761);
      h2 = Math.imul(h2 ^ k, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return 'copycal' + (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
  }

  // Marker line in a copy: "CopyCal<id hash> d<description hash> s<source event id>".
  const MARKER_LINE = /^copycal[a-z0-9]+(?: d([a-z0-9]+))?(?: s([a-z0-9_]+))?$/i;
  // The last one: CopyCal puts its own at the bottom; an original copied from a copy can carry another above it.
  const markerLineOf = desc => (desc || '').split('\n').map(l => l.match(MARKER_LINE)).filter(Boolean).pop() || null;
  // Fingerprint of the original's description (popup text, without a marker line), to notice it changed later.
  const fingerprintOf = desc => 'd' + markerOf((desc || '').split('\n').filter(l => !MARKER_LINE.test(l)).join('\n')).slice(7);

  const MAX_DESC = 5000;
  // Text position after `max` characters of the description, or null when it is shorter.
  function cutPoint(root, max) {
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let seen = 0;
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (seen + n.data.length > max) return { node: n, offset: max - seen };
      seen += n.data.length;
    }
    return null;
  }

  // Append the marker as the last line of the editor's description.
  async function addMarker(item) {
    const desc = field(FIELD.desc, '[role="textbox"]');
    if (!desc) throw new Fatal('Beschrijvingsveld niet gevonden, marker niet geplaatst. Niet opgeslagen; sluit de editor zonder opslaan.');
    const marker = markerOf(item.id);
    // Written as "CopyCal…" for the reader; matched without case (older copies have "copycal…", search ignores case).
    const shown = 'CopyCal' + marker.slice(7);
    const has = () => desc.innerText.toLowerCase().includes(marker);
    if (!has()) {
      realClick(desc);
      await sleep(300);
      desc.focus();
      // Google cuts a description that is too long at the end (about 7,000 characters of text were kept),
      // which would take the marker with it: cut a long one ourselves, so the marker stays the last line.
      const range = document.createRange();
      range.selectNodeContents(desc);
      range.collapse(false);
      const cut = cutPoint(desc, MAX_DESC);
      if (cut) range.setStart(cut.node, cut.offset);
      const sel = getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      const src = srcIdOf(item.id);
      const line = `${shown} ${fingerprintOf(item.desc)}${src ? ` s${src}` : ''}`;
      // Always an empty line above it.
      document.execCommand('insertText', false, `${cut ? '…' : ''}${norm(desc.innerText) ? '\n\n' : '\n'}${line}`);
      if (cut) log(`  ✂️ beschrijving ingekort tot ${MAX_DESC} tekens (Google kapt lange beschrijvingen af)`);
      await sleep(200);
    }
    if (!has()) {
      const active = document.activeElement;
      log(`  beschrijvingsveld: <${desc.tagName.toLowerCase()}> bewerkbaar: ${desc.isContentEditable} · ` +
        `${desc.innerText.length} tekens · focus: ${active === desc ? 'veld' : desc.contains(active) ? 'binnen veld' : `<${active?.tagName.toLowerCase()}> "${label(active || desc).slice(0, 30)}"`} · ` +
        `velden met dit label: ${document.querySelectorAll(FIELD.desc.map(n => `[aria-label="${n}"]`).join(', ')).length}`);
      throw new Fatal('Marker niet in de beschrijving gekomen. Niet opgeslagen; sluit de editor zonder opslaan.');
    }
    log(`  🏷️ marker: ${shown}`);
  }

  // Tasks, out of office and focus time have no "Copy to": create a new event in the destination with the task's title, time and description.
  async function copyAsNew(item, cfg, destId) {
    const before = allEventIds();
    const start = startFromWhen(item.when);
    if (!start) throw new Error(`datum onbekend ("${item.when}"), overgeslagen`);
    await closeBubble();
    const create = [...document.querySelectorAll('button[aria-haspopup="menu"]')]
      .find(b => visible(b) && b.innerText.split('\n').some(l => RE.create.test(l.trim())));
    if (!create) throw new Fatal('Knop "Maken / Create" niet gevonden.');
    await step(create, 'maken');
    const ev = await waitFor(() => menuItems().find(el => RE.event.test(label(el))), 3000);
    if (!ev) throw new Fatal('Menu-item "Afspraak / Event" niet gevonden.');
    await step(ev, 'afspraak');
    const more = await waitFor(() => bubble() && findIn(bubble(), RE.options, 'button'), 3000);
    if (!more) throw new Fatal('Knop "Meer opties / More options" niet gevonden.');
    await step(more, 'meer opties');
    if (!(await waitFor(() => field(FIELD.title), 6000))) throw new Fatal('Editor opent niet.');
    log('  editor geopend');

    const cal = field(FIELD.calendar, '[role="combobox"]');
    if (!cal) throw new Fatal('Agendakeuze niet gevonden in de editor. Niet opgeslagen.');
    if (norm(cal.innerText) !== norm(cfg.dest)) {
      await step(cal, 'agenda');
      const opt = await waitFor(() => [...document.querySelectorAll('[role="option"]')]
        .find(o => visible(o) && norm(o.innerText) === norm(cfg.dest)), 3000);
      if (!opt) throw new Fatal(`Agenda "${cfg.dest}" staat niet in de keuzelijst. Niet opgeslagen.`);
      await step(opt, 'kies agenda');
      await sleep(500);
    }
    if (norm(cal.innerText) !== norm(cfg.dest)) throw new Fatal('Doelagenda niet gekozen. Niet opgeslagen.');

    await typeInto(field(FIELD.title), item.copyTitle, 'titel', false);
    const allDay = field(FIELD.allDay);
    if (start.allDay && allDay && !allDay.checked) { await step(allDay, 'hele dag'); await sleep(500); }
    await setDateTime(start, item.when);
    const desc = field(FIELD.desc, '[role="textbox"]');
    if (item.desc && desc) {
      realClick(desc);
      desc.focus();
      document.execCommand('insertText', false, item.desc);
      log(`  ✎ beschrijving: ${item.desc.length} tekens`);
    }
    await addMarker(item);

    // Keep it from blocking time in the destination when the original doesn't (working locations never do).
    if (item.free || item.kind === 'werklocatie') {
      const showAs = field(FIELD.showAs, '[role="combobox"]');
      if (showAs && !/^(beschikbaar|vrij|free|available)$/i.test(norm(showAs.innerText))) {
        await step(showAs, 'tonen als');
        const opt = await waitFor(() => [...document.querySelectorAll('[role="option"]')]
          .find(o => visible(o) && /^(beschikbaar|vrij|free|available)$/i.test(norm(o.innerText))), 3000);
        if (opt) await step(opt, 'beschikbaar');
        else log('  ⚠️ optie "Beschikbaar" niet gevonden, blijft "Bezet"');
        await sleep(500);
      }
    }

    await stripReminders();
    if (slow) await sleep(3000);
    const check = editorMatches(item.when);
    if (!check.ok || field(FIELD.title)?.value !== item.copyTitle) {
      throw new Fatal('Editor toont niet de titel/dag/tijd van de taak. Niet opgeslagen; sluit de editor zonder opslaan.');
    }
    if (stopRequested) throw new Fatal('Gestopt vóór opslaan; de editor staat nog open, sluit hem zonder op te slaan.');
    await step(findIn(document, RE.save), 'opslaan');
    if (!(await confirmSave())) throw new Fatal('Na opslaan een onbekende melding, of de editor sluit niet. Gestopt.');
    return destId ? verifyCopy(item, destId, before) : null;
  }

  // Date and times in the full editor, from the popup's start and its "⋅09:00 – 09:30" line.
  async function setDateTime(start, when) {
    const lang = document.documentElement.lang || navigator.language;
    const fmtDate = d => new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', year: 'numeric' }).format(d);
    const fmtTime = d => new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit' }).format(d);
    // Events that span days carry their own end date (inclusive for all day); otherwise it's the start day.
    const spanEnd = endFromWhen(when, start);
    if (start.allDay) {
      await typeInto(field(FIELD.startDate), fmtDate(start.date), 'datum');
      // The default new event can run past midnight (late in the evening), which makes "all day" two days.
      await typeInto(field(FIELD.endDate), fmtDate(spanEnd || start.date), 'einddatum');
      return;
    }
    const t = [...(when.split('⋅')[1] || '').matchAll(/(\d{1,2}):(\d{2})/g)];
    let end = new Date(start.date);
    if (spanEnd) end = spanEnd;
    else if (t[1]) {
      end.setHours(Number(t[1][1]), Number(t[1][2]));
      if (end <= start.date) end.setDate(end.getDate() + 1); // past midnight
    } else end.setMinutes(end.getMinutes() + 30);
    await typeInto(field(FIELD.startDate), fmtDate(start.date), 'datum');
    await typeInto(field(FIELD.startTime), fmtTime(start.date), 'begintijd');
    await typeInto(field(FIELD.endTime), fmtTime(end), 'eindtijd');
    await typeInto(field(FIELD.endDate), fmtDate(end), 'einddatum');
  }

  // A copy found by its marker: open it in view, or else in a day view of its date.
  async function openCopy(hit) {
    if (!chipById(hit.id) && hit.key) {
      const k = hit.key;
      history.pushState({}, '', `${location.pathname.replace(/\/r\/.*$/, '')}/r/day/${1970 + (k >> 9)}/${(k >> 5) & 15}/${k & 31}`);
      window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
      await waitFor(() => chipById(hit.id), 8000);
    }
    return chipById(hit.id) ? openBubble(hit.id) : null;
  }

  // The original was moved, resized or renamed: change the existing copy in its own editor, so notes typed
  // into the copy stay. The description is left alone.
  // Returns true when the copy was replaced instead (the description changed as well, or the copy's marker
  // line lacks the fingerprint or source id, which editing in place would never add).
  async function updateCopy(item, cfg, destId) {
    // An original found outside the run carries its start, read in its own day view (the right year).
    const start = item.start || startFromWhen(item.when);
    if (!start) throw new Error(`datum onbekend ("${item.when}"), overgeslagen`);
    const d = await openCopy(item.hit);
    if (!d) throw new Error('copy kon niet geopend worden');
    const m = markerLineOf(readBubble(d, cfg).desc);
    if (m && (!m[1] || (srcIdOf(item.id) && !m[2]))) {
      log('  🏷️ copy zonder vingerafdruk of bron-ID: wordt vervangen');
      return replaceCopy(item, cfg, destId);
    }
    if (m && 'd' + m[1] !== fingerprintOf(item.desc)) {
      log('  📝 ook de beschrijving is gewijzigd: copy wordt vervangen');
      return replaceCopy(item, cfg, destId);
    }
    const edit = findIn(d, RE.edit);
    if (!edit) throw new Error('knop "Bewerken" niet gevonden');
    await step(edit, 'bewerken');
    if (!(await waitFor(() => field(FIELD.title), 6000))) throw new Fatal('Editor opent niet.');
    log('  editor geopend');
    if (start.allDay !== !!field(FIELD.allDay)?.checked) {
      throw new Fatal('Origineel en copy verschillen in "hele dag"; pas dit zelf aan. Niet opgeslagen; sluit de editor zonder opslaan.');
    }
    const title = item.copyTitle || item.title;
    if (field(FIELD.title).value !== title) await typeInto(field(FIELD.title), title, 'titel', false);
    await setDateTime(start, item.when);
    if (slow) await sleep(3000);
    const check = editorMatches(item.when, item.hit.id);
    const titleOk = field(FIELD.title)?.value === title;
    if (!check.ok || !titleOk) {
      log(`  controle: editorvak ${check.noRoot ? 'niet gevonden' : 'gevonden'} · dag ${check.dayOk ? 'ok' : 'fout'} · ` +
        `tijd ${check.timeOk ? 'ok' : 'fout'} · titel ${titleOk ? 'ok' : `fout ("${field(FIELD.title)?.value}")`}`);
      throw new Fatal('Editor toont niet de titel/dag/tijd van het origineel. Niet opgeslagen; sluit de editor zonder opslaan.');
    }
    if (stopRequested) throw new Fatal('Gestopt vóór opslaan; de editor staat nog open, sluit hem zonder op te slaan.');
    await step(findIn(document, RE.save), 'opslaan');
    if (!(await confirmSave())) throw new Fatal('Na opslaan een onbekende melding, of de editor sluit niet. Gestopt.');
    await closeBubble();
    await backToPeriod(true);
    const time = item.when.split('⋅')[1]?.match(/\d{1,2}:\d{2}/)?.[0];
    if (!(await waitFor(() => { const c = chipById(item.hit.id); return c && (!time || c.innerText.includes(time)); }, 15000))) {
      throw new Fatal('Bijgewerkt, maar de copy staat na 15 s niet op de nieuwe tijd in beeld. Gestopt; kijk waar hij is beland.');
    }
    if (m) store.index[markerOf(item.id)] = { fp: 'd' + m[1], copy: item.hit.id, src: srcIdOf(item.id), ms: !!m[2], t: Date.now() };
    return false;
  }

  // Make a fresh copy of the original, and only once it shows up delete the old copy (to Calendar's trash).
  async function replaceCopy(item, cfg, destId) {
    await closeBubble();
    await backToPeriod(true);
    const before = allEventIds();
    await (item.kind ? copyAsNew : copyEvent)(item, cfg, null);
    await closeBubble();
    await backToPeriod();
    const title = item.copyTitle || item.title;
    const fresh = await waitFor(() => [...document.querySelectorAll('[data-eventid]')].find(el => visible(el)
      && !before.has(el.getAttribute('data-eventid')) && calIdOf(el.getAttribute('data-eventid')) === destId
      && el.innerText.includes(title)), 15000);
    if (!fresh) throw new Fatal('Nieuwe copy staat na 15 s niet in beeld; de oude is niet verwijderd. Gestopt.');
    remember(item, fresh.getAttribute('data-eventid'));
    const d = await openCopy(item.hit);
    if (!d) throw new Fatal('Oude copy kon niet geopend worden; er staan er nu twee, verwijder de oude zelf. Gestopt.');
    if (calIdOf(item.hit.id) !== destId) throw new Fatal('Oude copy staat niet in de doelagenda?! Niets verwijderd. Gestopt.');
    const del = findIn(d, RE.del);
    if (!del) throw new Fatal('Knop "Afspraak verwijderen" niet gevonden; er staan er nu twee, verwijder de oude zelf. Gestopt.');
    if (stopRequested) throw new Fatal('Gestopt vóór verwijderen; er staan er nu twee, verwijder de oude zelf.');
    await step(del, 'oude copy verwijderen');
    // A single event without guests is deleted at once; just in case, confirm a "Delete" dialog.
    if (!(await waitFor(() => !chipById(item.hit.id), 3000))) {
      const confirm = bubble() && findIn(bubble(), RE.del);
      if (confirm) await step(confirm, 'bevestigen');
      if (!(await waitFor(() => !chipById(item.hit.id), 8000))) throw new Fatal('Oude copy is na 10 s nog niet weg. Gestopt; kijk wat er staat.');
    }
    await backToPeriod(true);
    return true;
  }

  const GONE = '(verwijderd) ';
  const NOT_OPEN = /(kan de gevraagde afspraak niet openen|could ?n[o']t open the requested event)/i;

  // Close an editor CopyCal only read and never typed in, with its own close button ("discard changes").
  async function closeEditor() {
    const x = [...document.querySelectorAll('button, [role="button"]')].find(b => visible(b)
      && /^(afspraakwijzigingen annuleren|discard changes|cancel event changes)$/i.test(b.getAttribute('aria-label') || ''));
    if (x) realClick(x);
    if (!(await waitFor(() => !field(FIELD.title), 4000))) {
      throw new Fatal('Editor van het origineel sluit niet. Sluit hem zonder op te slaan (kruisje linksboven). Gestopt.');
    }
  }

  // Low-key notice while Calendar shows other pages (search, an original's editor or day view), so the run
  // doesn't look finished: the text and a ring counting the seconds. Returns a function that removes it.
  function showBusy(text) {
    document.getElementById('copycal-busy')?.remove();
    const el = (tag, css, txt) => Object.assign(document.createElement(tag), { style: css, textContent: txt ?? '' });
    const box = el('div', 'position:fixed;bottom:24px;left:50%;transform:translateX(-50%);z-index:2147483647;pointer-events:none;' +
      'display:flex;align-items:center;gap:10px;background:#202124;color:#e8eaed;border:1px solid #5f6368;border-radius:20px;' +
      'box-shadow:0 4px 12px rgba(0,0,0,.4);padding:5px 14px 5px 6px;font:13px system-ui,sans-serif;opacity:.92;max-width:420px');
    box.id = 'copycal-busy';
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    for (const [k, v] of Object.entries({ width: 26, height: 26, viewBox: '0 0 36 36' })) svg.setAttribute(k, v);
    const C = 2 * Math.PI * 15;
    const ring = stroke => {
      const c = document.createElementNS(ns, 'circle');
      for (const [k, v] of Object.entries({ cx: 18, cy: 18, r: 15, fill: 'none', stroke, 'stroke-width': 3 })) c.setAttribute(k, v);
      return c;
    };
    const arc = ring('#8ab4f8');
    arc.style.cssText = `stroke-dasharray:${C};transform:rotate(-90deg);transform-origin:center`;
    const num = document.createElementNS(ns, 'text');
    for (const [k, v] of Object.entries({ x: 18, y: 24, 'text-anchor': 'middle', fill: '#e8eaed', 'font-size': 16 })) num.setAttribute(k, v);
    svg.append(ring('#5f6368'), arc, num);
    box.append(svg, el('span', 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap', `CopyCal · ${text}`));
    document.body.appendChild(box);
    const t0 = Date.now();
    const draw = () => {
      const t = (Date.now() - t0) / 1000;
      arc.style.strokeDashoffset = C * (1 - (t % 1));
      num.textContent = Math.floor(t) + 1;
    };
    draw();
    const tick = setInterval(draw, 100);
    return () => { clearInterval(tick); box.remove(); };
  }

  // Switch the page like a period: a reload would end the run.
  function goPath(path) {
    history.pushState({}, '', path);
    window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
  }

  // An original that moved out of view: Calendar's editor URL opens it by id from anywhere, only to read its
  // date; nothing is typed there. Then its day view, where its popup gives title, time and description like any
  // other original. Returns { item, home } when found, 'gone' when Calendar can't open it, null when unclear.
  // Call backToPeriod() afterwards.
  async function findOriginal(src, cfg) {
    const base = location.pathname.replace(/\/r\/.*$/, '');
    const source = cfg.source.toLowerCase();
    const raw = btoa(`${src} ${cfg.source}`).replace(/=+$/, '');
    let state = null;
    // data-eventid has shown no padding and no +/ so far; try the other base64 alphabet before calling it gone.
    for (const eid of new Set([raw.replace(/\+/g, '-').replace(/\//g, '_'), raw])) {
      // Calendar keeps its last notice as hidden text for screen readers, so only a notice set now counts.
      // An event outside the loaded range can still open after the notice: give it 3 s.
      let noticeAt = 0;
      const watch = new MutationObserver(ms => {
        const hit = ms.some(m => (m.target.nodeType === 1 ? m.target : m.target.parentElement)
          ?.closest('[role="alert"], [aria-live]')?.innerText.match(NOT_OPEN));
        if (hit && !noticeAt) noticeAt = Date.now();
      });
      watch.observe(document.body, { subtree: true, childList: true, characterData: true });
      goPath(`${base}/r/eventedit/${eid}`);
      state = await waitFor(() => (field(FIELD.title) && field(FIELD.startDate)?.value ? 'open'
        : noticeAt && Date.now() - noticeAt > 3000 ? 'gone' : null), 15000);
      watch.disconnect();
      if (state === 'open') break;
      history.back();
      // It may still open late: then it isn't gone.
      if (await waitFor(() => field(FIELD.title), 2000)) {
        await closeEditor();
        return null;
      }
      if (state !== 'gone') return null;
    }
    if (state !== 'open') return state;
    await sleep(500);
    const date = parseDate(field(FIELD.startDate).value);
    history.back();
    if (!(await waitFor(() => !field(FIELD.title), 4000))) await closeEditor();
    if (!date) { log('  datum van het origineel niet te lezen'); return null; }
    goPath(`${base}/r/day/${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`);
    const chip = await waitFor(() => [...document.querySelectorAll('[data-eventid]')].find(el => visible(el)
      && srcIdOf(el.getAttribute('data-eventid')) === src && calIdOf(el.getAttribute('data-eventid')) === source), 8000);
    if (!chip) { log(`  origineel niet in de dagweergave van ${date.toLocaleDateString()} (geweigerd en verborgen?)`); return null; }
    await sleep(800);
    const id = chip.getAttribute('data-eventid');
    const c = chipInfo(id);
    const d = await openBubble(id);
    if (!d) return null;
    const { isDest, ...info } = readBubble(d, cfg);
    await closeBubble();
    const item = { id, calId: source, cal: 'source', chip: c.parts.join(', '), loc: c.loc, ...info, start: startFromWhen(info.when) };
    if ((item.kind = kindOf(item))) item.copyTitle = copyTitleOf(item);
    return { item, home: { title: document.title, name: periodName(), path: location.pathname } };
  }

  // The original is gone: mark the copy in its title, never delete it.
  async function markGone(item) {
    const d = await openBubble(item.id);
    if (!d) throw new Error('copy kon niet geopend worden');
    const edit = findIn(d, RE.edit);
    if (!edit) throw new Error('knop "Bewerken" niet gevonden');
    await step(edit, 'bewerken');
    if (!(await waitFor(() => field(FIELD.title), 6000))) throw new Fatal('Editor opent niet.');
    log('  editor geopend');
    const title = GONE + field(FIELD.title).value;
    await typeInto(field(FIELD.title), title, 'titel', false);
    if (field(FIELD.title)?.value !== title) throw new Fatal('Titel niet aangepast. Niet opgeslagen; sluit de editor zonder opslaan.');
    if (slow) await sleep(3000);
    if (stopRequested) throw new Fatal('Gestopt vóór opslaan; de editor staat nog open, sluit hem zonder op te slaan.');
    await step(findIn(document, RE.save), 'opslaan');
    if (!(await confirmSave())) throw new Fatal('Na opslaan een onbekende melding, of de editor sluit niet. Gestopt.');
    await closeBubble();
    await backToPeriod(true);
    if (!(await waitFor(() => norm(chipById(item.id)?.innerText).includes(GONE.trim()), 15000))) {
      log('  ⚠️ opgeslagen, maar de nieuwe titel staat (nog) niet op het blokje');
    }
  }

  // "Copy to" on a series instance opens the editor at 1 Jan 1970 with the series' recurrence.
  // Turn it into a single event on the instance's own date and start time.
  async function fixSeriesCopy(item) {
    // The popup wins: a moved instance keeps its original slot in the id.
    const start = startFromWhen(item.when) || instanceStart(item.id);
    if (!start) throw new Fatal('Reeks, maar de datum van dit exemplaar is onbekend. Niet opgeslagen.');
    const root = editorRoot();
    if (!root) throw new Fatal('Editorvelden niet gevonden. Niet opgeslagen.');
    const fields = () => [...root.querySelectorAll(
      'input, button, [role="button"], [role="combobox"], [role="listbox"], [aria-haspopup]')].filter(visible);
    const text = el => norm(el.value ?? '') || label(el);

    const rec = fields().find(el => RE.recurring.test(text(el)))
      || [...root.querySelectorAll('*')].find(el => visible(el) && !el.children.length && RE.recurring.test(norm(el.textContent)));
    if (!rec && item.recurring) throw new Fatal('Herhalingskeuze niet gevonden in de editor. Niet opgeslagen.');
    if (rec) {
      await step(rec, 'herhaling');
      const choices = () => [...document.querySelectorAll('[role="option"], [role="menuitem"], [role="menuitemradio"], li')]
        .filter(visible);
      const none = await waitFor(() => choices().find(el => RE.noRepeat.test(label(el))), 3000);
      if (!none) {
        log(`  zichtbare opties: ${choices().map(el => `"${label(el).slice(0, 40)}"`).slice(0, 12).join(', ') || '(geen: lijst niet opengeklapt?)'}`);
        throw new Fatal('Optie "Wordt niet herhaald / Does not repeat" niet gevonden. Niet opgeslagen.');
      }
      await step(none, 'niet herhalen');
      await sleep(500);
    }

    const lang = document.documentElement.lang || navigator.language;
    const fmtDate = d => new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', year: 'numeric' }).format(d);
    const dateFields = () => fields().filter(el => /\b(19|20)\d{2}\b/.test(text(el)));
    if (!dateFields().length) throw new Fatal('Datumveld niet gevonden. Niet opgeslagen.');
    await typeInto(dateFields()[0], fmtDate(start.date), 'datum');

    // Google doesn't move the end date along, so a series that started earlier would end before it begins.
    const ends = dateFields();
    if (ends.length > 1) {
      const t = [...item.when.matchAll(/(\d{1,2}):(\d{2})/g)].map(m => m[1] * 60 + Number(m[2]));
      const end = new Date(start.date);
      if (t.length > 1 && t[1] < t[0]) end.setDate(end.getDate() + 1); // past midnight
      await typeInto(ends[ends.length - 1], fmtDate(end), 'einddatum');
    }

    if (!start.allDay) {
      const timeField = fields().find(el => /^\d{1,2}:\d{2}/.test(text(el)));
      if (!timeField) throw new Fatal('Tijdveld niet gevonden. Niet opgeslagen.');
      await typeInto(timeField, new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit' }).format(start.date), 'begintijd');
    }
  }

  async function copyEvent(item, cfg, destId) {
    const before = allEventIds();
    const d = await openBubble(item.id);
    if (!d) throw new Error('popup opent niet');
    const opt = findIn(d, RE.options);
    if (!opt) throw new Error('Options/Opties-knop niet gevonden');
    await step(opt, 'menu');
    const target = await pickCopyTo(cfg.dest);
    if (!target) {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
      await closeBubble();
      throw new NotInMenu(`Geen "Copy to / Kopiëren naar ${cfg.dest}" in het menu: klopt de naam, en heb je schrijfrechten op die agenda?`);
    }
    await step(target, 'kopiëren');

    // "Copy to" usually opens the event editor; if it copies directly there is no Save button.
    const save = await waitFor(() => findIn(document, RE.save), 6000);
    log(save ? '  editor geopend' : '  geen editor (direct gekopieerd?)');
    if (save) {
      // Guests and reminders never go along: no invites from the copy, no second alert.
      await stripGuests();
      await stripReminders();
      if (item.loc && field(FIELD.location)) await setLocation(item.loc);
      await addMarker(item);
      if (item.recurring || !editorMatches(item.when).ok) await fixSeriesCopy(item);
      if (slow) await sleep(3000); // time to look at the editor before saving
      const check = editorMatches(item.when);
      if (!check.ok) {
        throw new Fatal(`Editor toont niet ${check.dayOk ? '' : 'de dag '}${check.timeOk ? '' : 'de begintijd '}van het origineel. ` +
          'Niet opgeslagen; sluit de editor zonder opslaan.');
      }
      if (stopRequested) throw new Fatal('Gestopt vóór opslaan; de editor staat nog open, sluit hem zonder op te slaan.');
      await step(save, 'opslaan');
      if (!(await confirmSave())) {
        throw new Fatal('Na opslaan een onbekende melding, of de editor sluit niet. Gestopt; handel dit event zelf af.');
      }
    }
    await closeBubble();
    return destId ? verifyCopy(item, destId, before) : null;
  }

  // Types without "Copy to": icon in the dry run and the setting that switches copying them on.
  const KINDS = {
    taak: { icon: '📋', opt: 'copyTasks', prefix: 'Taak: ' },
    afwezig: { icon: '🚫', opt: 'copyOoo', prefix: 'Afwezig: ' },
    focus: { icon: '🎧', opt: 'copyFocus', prefix: 'Focus: ' },
    werklocatie: { icon: '📍', opt: 'copyWorkloc', prefix: 'Locatie: ' },
  };
  // Title of the new event: a type prefix, so a copied task doesn't read as a meeting.
  function copyTitleOf(i) {
    const { prefix } = KINDS[i.kind];
    const base = i.kind === 'werklocatie' ? i.title.replace(/^(werklocatie|working location):\s*/i, '') : i.title;
    return base.toLowerCase().startsWith(prefix.toLowerCase()) ? base : prefix + base;
  }
  function kindOf(i) {
    if (i.id.startsWith('_WL_')) return 'werklocatie';
    if (/^(ttb|tasks)_/.test(i.id) || /(^|, )(taak|task):/i.test(i.chip)) return 'taak';
    if (/(^|, )(afwezig|out of office):/i.test(i.chip)) return 'afwezig';
    if (/(^|, )(tijd om te focussen|focus time):/i.test(i.chip)) return 'focus';
    return null;
  }

  // Summary card in the page when a run ends: closes itself after a countdown (paused while the mouse is on it),
  // or with OK; "CopyCal" opens the settings popup.
  function showSummary(title, lines, seconds = 8) {
    document.getElementById('copycal-summary')?.remove();
    const el = (tag, css, text) => Object.assign(document.createElement(tag), { style: css, textContent: text ?? '' });
    const box = el('div', 'position:fixed;top:24px;left:50%;transform:translateX(-50%);z-index:2147483647;' +
      'background:#202124;color:#e8eaed;border:1px solid #5f6368;border-radius:12px;box-shadow:0 8px 24px rgba(0,0,0,.45);' +
      'padding:16px 20px;font:14px/1.5 system-ui,sans-serif;min-width:300px;max-width:440px');
    box.id = 'copycal-summary';
    const head = el('div', 'display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:8px');
    head.append(el('div', 'font-size:17px;font-weight:600', title));
    // Countdown ring: the stroke runs out with the time left, the remaining seconds in the middle.
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('width', '36');
    svg.setAttribute('height', '36');
    svg.setAttribute('viewBox', '0 0 36 36');
    const C = 2 * Math.PI * 15;
    const ring = (stroke, extra = '') => {
      const c = document.createElementNS(ns, 'circle');
      for (const [k, v] of Object.entries({ cx: 18, cy: 18, r: 15, fill: 'none', stroke, 'stroke-width': 3 })) c.setAttribute(k, v);
      c.style.cssText = extra;
      return c;
    };
    const bar = ring('#8ab4f8', `stroke-dasharray:${C};transform:rotate(-90deg);transform-origin:center`);
    const num = document.createElementNS(ns, 'text');
    for (const [k, v] of Object.entries({ x: 18, y: 23, 'text-anchor': 'middle', fill: '#e8eaed', 'font-size': 14 })) num.setAttribute(k, v);
    svg.append(ring('#5f6368'), bar, num);
    head.append(svg);
    box.append(head);
    for (const line of lines) box.append(el('div', '', line));
    box.append(el('div', 'margin-top:10px;font-size:12px;color:#9aa0a6', 'Kijk in de log voor meer informatie'));
    const buttons = el('div', 'display:flex;justify-content:flex-end;gap:8px;margin-top:12px');
    const button = (text, primary) => el('button', 'font:500 14px system-ui,sans-serif;padding:6px 16px;border-radius:16px;cursor:pointer;' +
      (primary ? 'background:#8ab4f8;color:#202124;border:0' : 'background:none;color:#8ab4f8;border:1px solid #5f6368'), text);
    const open = button('CopyCal', false);
    const ok = button('OK', true);
    buttons.append(open, ok);
    box.append(buttons);
    document.body.appendChild(box);

    let left = seconds * 1000;
    let paused = false;
    const draw = () => {
      bar.style.strokeDashoffset = C * (1 - left / (seconds * 1000));
      num.textContent = Math.ceil(left / 1000);
    };
    draw();
    const tick = setInterval(() => {
      if (paused) return;
      left -= 100;
      draw();
      if (left <= 0) close();
    }, 100);
    const close = () => { clearInterval(tick); box.remove(); };
    box.addEventListener('mouseenter', () => { paused = true; });
    box.addEventListener('mouseleave', () => { paused = false; });
    ok.addEventListener('click', close);
    open.addEventListener('click', () => { chrome.runtime.sendMessage({ type: 'openPopup' }); close(); });
  }
  const duration = t0 => { const s = Math.round((Date.now() - t0) / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

  // What a chip in the grid says without opening it. Its innerText holds an accessible summary
  // ("Van 08:30 tot 10:00, Teamoverleg, Jan Jansen, …, 9 november 2026") next to the visible title.
  function chipInfo(id) {
    const lines = (chipById(id)?.innerText || '').split('\n').map(norm).filter(Boolean);
    const summary = lines.reduce((a, b) => (b.split(',').length > a.split(',').length ? b : a), '');
    const parts = summary.split(',').map(norm).filter(Boolean);
    let date = parts.find(p => /\b\d{4}\b/.test(p)) || '';
    let time = summary.match(/\d{1,2}:\d{2}/)?.[0] || '';
    // An all-day working location only shows its name; date (and time) come from the id.
    if (id.startsWith('_WL_') && !date) {
      const [start, end] = id.slice(4).split('__').map(Number);
      const lang = document.documentElement.lang || navigator.language;
      date = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(start));
      if (end - start < 864e5) time = new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit' }).format(new Date(start));
      parts.push(...lines);
    }
    const title = lines.find(l => l !== summary && !/^[,\s]*$/.test(l) && !/^\d{1,2}:\d{2}/.test(l)) || '';
    // Location: the "Locatie: …" part before the date ("Geen locatie" has no colon); skip "Agenda: <name>".
    const di = parts.findIndex(p => /\b\d{4}\b/.test(p));
    const k = parts.findIndex((p, j) => j >= 2 && j < di && /^[^:]{1,20}:\s/.test(p) && !/^(agenda|calendar):/i.test(p));
    const loc = k < 0 ? '' : [parts[k].replace(/^[^:]{1,20}:\s*/, ''), ...parts.slice(k + 1, di)].join(', ');
    return { id, parts, date, time, title, loc, slot: `${date}|${time}` };
  }
  const sigOf = (c, title) => `${c.slot}|${title}`.toLowerCase();
  // A copy is a plain event: its title is the second summary part ("Van …, <title>, …" / "Hele dag, <title>, …").
  const destSigOf = c => sigOf(c, Object.values(KINDS).reduce((t, k) =>
    t.toLowerCase().startsWith(k.prefix.toLowerCase()) ? t.slice(k.prefix.length) : t, c.parts[1] || ''));
  // A source chip matches when one of its summary parts (with or without a "taak:"-style label) is the copy's title.
  // Returns the matching copy's chip id.
  const chipCopied = (c, destSigs) =>
    c.parts.flatMap(p => [p, p.replace(/^[^:]{1,30}:\s*/, '')]).map(p => destSigs.get(sigOf(c, p))).find(Boolean);

  // Language-neutral attributes first; the text pattern is a fallback.
  const hiddenEventButtons = () => [...new Set([
    ...document.querySelectorAll('[data-opens-day-overview][data-stacked-layout-chip]'),
    ...[...document.querySelectorAll('[role="button"], button')].filter(b => /^(\+\s*\d+|nog \d+|\d+ more)$/i.test(norm(b.innerText))),
  ])].filter(visible);

  // Current view from the view container's key, language-independent:
  // DAY, WEEK, CUSTOM_DAYS (e.g. 5 days) work; MONTH, YEAR, CUSTOM_WEEKS and AGENDA (schedule) don't.
  const VIEWS_OK = ['DAY', 'WEEK', 'CUSTOM_DAYS'];
  const currentView = () => {
    const keys = [...document.querySelectorAll('[data-viewkey]')].filter(e => /^[A-Z_]+$/.test(e.getAttribute('data-viewkey')));
    return (keys.find(visible) || keys[0])?.getAttribute('data-viewkey') || null;
  };
  const periodName = () => document.title.split(' - ').pop();

  // Dated URL of the period in view, from the day columns: data-datekey = ((year - 1970) << 9) | (month << 5) | day.
  // Needed because a URL without a date means "around today", and Calendar sometimes returns there after a save.
  function periodPath() {
    const main = document.querySelector('[role="main"]') || document;
    const keys = [...main.querySelectorAll('[data-datekey]')].filter(visible).map(e => +e.getAttribute('data-datekey')).filter(k => k > 0);
    const view = location.pathname.match(/\/r\/([a-z]+)/)?.[1];
    if (!keys.length || !view) return null;
    const k = Math.min(...keys);
    return `${location.pathname.replace(/\/r\/.*$/, '')}/r/${view}/${1970 + (k >> 9)}/${(k >> 5) & 15}/${k & 31}`;
  }

  // The period the current run works on; after saving a copy Calendar may show another one (e.g. "5 days from today").
  let home = null;
  async function backToPeriod(quiet = false) {
    if (!home || document.title === home.title) return;
    if (!home.path) throw new Fatal(`Calendar toont "${periodName()}" in plaats van "${home.name}". Gestopt.`);
    if (!quiet) log(`  ↪︎ Calendar sprong naar "${periodName()}", terug naar "${home.name}"`);
    history.pushState({}, '', home.path);
    window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
    if (!(await waitFor(() => document.title === home.title, 5000))) {
      throw new Fatal(`Kan niet terug naar "${home.name}" (staat op "${periodName()}"). Gestopt.`);
    }
    let last = '';
    let since = Date.now();
    await waitFor(() => {
      const now = visibleEventIds().join();
      if (now !== last) { last = now; since = Date.now(); }
      return Date.now() - since > 800;
    }, 6000);
  }

  // Calendar search on a copy marker (switched like a period, no reload). Returns the hits in the destination
  // ({ id, key: data-datekey, text: "3 dec 2026 15:45 – 16:50" }), or null when the result list doesn't show up.
  // Call backToPeriod() afterwards.
  async function findByMarker(marker, destId) {
    history.pushState({}, '', `${location.pathname.replace(/\/r\/.*$/, '')}/r/search?q=${marker}`);
    window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
    const main = () => document.querySelector('[role="main"]');
    if (!(await waitFor(() => /^(zoekresultaten|search results)/i.test(norm(main()?.innerText)), 8000))) return null;
    let last = '';
    let since = Date.now();
    await waitFor(() => {
      const now = norm(main()?.innerText);
      if (now !== last) { last = now; since = Date.now(); }
      return Date.now() - since > 1000;
    }, 6000);
    const lang = document.documentElement.lang || navigator.language;
    const hits = new Map();
    for (const el of main().querySelectorAll('[data-eventid][role="button"]')) {
      const id = el.getAttribute('data-eventid');
      if (calIdOf(id) !== destId || hits.has(id)) continue;
      const k = +el.closest('[data-datekey]')?.getAttribute('data-datekey');
      const date = k ? new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', year: 'numeric' })
        .format(new Date(1970 + (k >> 9), ((k >> 5) & 15) - 1, k & 31)) : '?';
      const time = norm(el.closest('[data-eventchip]')?.innerText).match(/\d{1,2}:\d{2}\s*–\s*\d{1,2}:\d{2}/)?.[0];
      hits.set(id, { id, key: k || null, text: `${date} ${time || '(hele dag)'}` });
    }
    return [...hits.values()];
  }

  // Calendar's own previous/next arrow ("Volgende week / dag / periode"), then wait until the chips settle.
  async function shiftPeriod(dir) {
    const re = dir > 0 ? RE.next : RE.prev;
    const btn = [...document.querySelectorAll('button, [role="button"]')].find(b => visible(b) && re.test(b.getAttribute('aria-label') || ''));
    if (!btn) throw new Fatal(`Knop "${dir > 0 ? 'Volgende' : 'Vorige'} periode" niet gevonden.`);
    await whileHidden();
    const from = location.pathname;
    realClick(btn);
    if (!(await waitFor(() => location.pathname !== from, 5000))) throw new Fatal('Andere periode opent niet.');
    let last = '';
    let since = Date.now();
    await waitFor(() => {
      const now = visibleEventIds().join();
      if (now !== last) { last = now; since = Date.now(); }
      return Date.now() - since > 1000;
    }, 8000);
  }

  // One run: the current period plus `ahead` periods forward, then back to where it started.
  async function run(cfg) {
    const t0 = Date.now();
    running = true;
    stopRequested = false;
    slow = !!cfg.slow;
    logLines = [];
    runTimes = {};
    await store.load();
    log(`▶️ CopyCal ${VERSION} start ${cfg.dryRun ? '(proefdraai)' : ''} → doel: "${cfg.dest}"`);
    const on = k => (cfg[k] ? 'aan' : 'uit');
    const excl = (cfg.exclude || '').split(/[\n,]/).map(norm).filter(Boolean);
    const periods = 1 + Math.max(0, Math.floor(cfg.ahead) || 0);
    log(`⚙️ bron: ${cfg.source || '?'} · limiet: ${cfg.limit || 'geen'} · periodes vooruit: ${periods - 1} · pauze: ${cfg.delay} ms · ` +
      `beschrijvingen controleren: ${{ off: 'uit', weekly: 'elke 7 dagen', always: 'altijd' }[cfg.descMode] || '?'} · gewijzigde bijwerken: ${on('updateMoved')} · ` +
      `ook: ${Object.values(KINDS).filter(k => cfg[k.opt]).map(k => k.icon).join('') || 'geen'} · ` +
      `uitsluiten: ${excl.length ? excl.join(', ') : 'niets'}${cfg.slow ? ' · langzaam' : ''}${cfg.verbose ? ' · uitgebreid log' : ''}`);

    const view = currentView();
    if (!VIEWS_OK.includes(view)) {
      log(`⛔ Weergave ${view || 'onbekend'} wordt niet ondersteund. Kies dag, week of een aantal dagen (bijv. 5 dagen).`);
      showSummary('⛔ CopyCal niet gestart', [`Deze weergave (${periodName()}) wordt niet ondersteund.`,
        'Kies dag-, week- of 5-dagenweergave en start opnieuw.'], 8);
      return;
    }

    // A hidden destination hides earlier copies: no duplicate check and no verification after saving.
    const destBox = calendarBoxes().find(b => b.name === norm(cfg.dest));
    if (!destBox) {
      log(`⚠️ Doelagenda "${cfg.dest}" niet in de zijbalk gevonden (ingeklapt?). Kan niet controleren of hij aangevinkt is.`);
    } else if (!destBox.checked) {
      log(`⛔ Doelagenda "${cfg.dest}" is uitgevinkt. Vink hem aan in de zijbalk, anders worden kopieën dubbel gemaakt.`);
      showSummary('⛔ CopyCal niet gestart', [`Doelagenda "${cfg.dest}" is uitgevinkt.`, 'Vink hem aan in de zijbalk en start opnieuw.'], 8);
      return;
    }

    const total = { done: 0, updated: 0, moved: 0, marked: 0, gone: 0, toDo: 0, updates: 0, moves: 0, newOnes: 0, alreadyCopied: 0, excluded: 0, changed: 0, uncopyable: 0, failed: 0 };
    const hidden = [];
    let error = false;
    let moved = 0;
    let ran = 0;
    try {
      for (let p = 0; p < periods; p++) {
        if (cfg.limit > 0 && total.toDo >= cfg.limit) { log(`Limiet van ${cfg.limit} bereikt, verdere periodes overgeslagen.`); break; }
        if (p) { await shiftPeriod(1); moved++; }
        if (stopRequested) break;
        if (periods > 1) log(`📅 Periode ${p + 1}/${periods}: ${periodName()}`);
        const r = await runPeriod({ ...cfg, limit: cfg.limit > 0 ? cfg.limit - total.toDo : 0 }, `${p + 1}/${periods}`);
        ran++;
        for (const k in total) total[k] += r[k] || 0;
        for (const d of r.checkedDays || []) store.checked[d] = Date.now();
        await store.save();
        if (r.hidden) hidden.push(periodName());
        if (r.error) { error = true; break; }
        if (stopRequested) break;
      }
    } catch (e) {
      log(`❌ ${e.message}`);
      error = true;
    }
    home = null;
    // Back to the start period, unless an error may have left an editor open.
    if (moved && !error) {
      log('↩︎ terug naar de beginperiode');
      try { for (; moved > 0; moved--) await shiftPeriod(-1); } catch (e) { log(`⚠️ ${e.message}`); }
    }
    log(`⏱️ Duur: ${duration(t0)}`);

    const lines = [
      ...(periods > 1 ? [`📅 Periodes: ${ran}/${periods}`] : []),
      ...(hidden.length ? [`⛔ Overgeslagen (verborgen afspraken): ${hidden.join(', ')}`] : []),
    ];
    if (cfg.dryRun) {
      showSummary(stopRequested ? '⏹️ CopyCal gestopt' : '🔍 Proefdraai klaar', [
        `➜ Te kopiëren: ${total.toDo - total.updates - total.moves - total.gone}${total.newOnes ? ` (waarvan ${total.newOnes} als nieuwe afspraak)` : ''}`,
        `⏭️ Al gekopieerd: ${total.alreadyCopied}`,
        ...(total.updates ? [`📍 Locatie bij te werken: ${total.updates}`] : []),
        ...(total.moves ? [`🔀 Copy bij te werken: ${total.moves}`] : []),
        ...(total.gone ? [`🗑️ Origineel verwijderd, te markeren: ${total.gone}`] : []),
        `🚫 Uitgesloten: ${total.excluded}`,
        ...(total.changed > total.moves ? [`🔀 Verplaatst/gewijzigd (zelf aanpassen): ${total.changed - total.moves}`] : []),
        ...lines,
        `⏱️ Duur: ${duration(t0)}`,
      ], hidden.length ? 12 : 8);
      return;
    }
    const title = stopRequested ? '⏹️ CopyCal gestopt' : error ? '❌ CopyCal gestopt na een fout'
      : total.failed || hidden.length ? '⚠️ CopyCal klaar, met fouten' : '✅ CopyCal voltooid!!';
    showSummary(title, [
      ...(total.updated ? [`📍 Locatie bijgewerkt: ${total.updated}`] : []),
      ...(total.moves ? [`🔀 Copy bijgewerkt: ${total.moved}/${total.moves}`] : []),
      ...(total.gone ? [`🗑️ Gemarkeerd als verwijderd: ${total.marked}/${total.gone}`] : []),
      `✅ Gekopieerd: ${total.done}/${total.toDo - total.updates - total.moves - total.gone}${total.newOnes ? ` (waarvan ${total.newOnes} als nieuwe afspraak)` : ''}`,
      `⏭️ Al gekopieerd: ${total.alreadyCopied}`,
      `🚫 Uitgesloten: ${total.excluded}`,
      ...(total.changed > total.moves ? [`🔀 Verplaatst/gewijzigd (zelf aanpassen): ${total.changed - total.moves}`] : []),
      ...(total.uncopyable ? [`⏭️ Niet kopieerbaar: ${total.uncopyable}`] : []),
      ...(total.failed ? [`❌ Mislukt: ${total.failed}`] : []),
      ...lines,
      `⏱️ Duur: ${duration(t0)}`,
    ], error || total.failed || hidden.length ? 12 : 8);
  }

  // Scan and copy the period in view. Returns counts for the summary.
  async function runPeriod(cfg, tag) {
    // Badge prefix when the run spans several periods: "periode 2 van 4 · ".
    const periodTag = tag === '1/1' ? '{eta} · ' : `periode ${tag.replace('/', ' van ')} {eta} · `;
    // Countdown for this period: the scan and searches first (estimated from the chips), then the work.
    etaEnd = null;
    const workOf = i => ({ move: 'move', replace: 'replace', gone: 'gone', update: 'update' })[i.cal] || 'copy';
    const plan = rest => {
      etaEnd = rest.length && Object.keys(runTimes).length
        ? Date.now() + 1000 * rest.reduce((t, i) => t + avgS(workOf(i)) + cfg.delay / 1000, 0) : null;
    };
    // Scanning and searching: shown only when it takes over 10 s (else it would just flash by); once shown it
    // stays until the work starts.
    const scanEta = sec => {
      etaEnd = Object.keys(runTimes).length && (sec > 10 || etaEnd) ? Date.now() + sec * 1000 : null;
    };
    // Measures popups opened since `from`, spread over the time they took.
    const timeOpens = (from, t0) => { for (let k = opened - from; k > 0; k--) measure('open', (Date.now() - t0) / (opened - from)); };
    home = { title: document.title, name: periodName(), path: periodPath() };
    // "+3 more" hides events (crowded all-day row): they would be skipped, and hidden copies
    // in the destination would get copied twice.
    const more = hiddenEventButtons();
    if (more.length) {
      log(`⛔ ${more.length}× "${label(more[0])}" in beeld: er zijn verborgen afspraken, periode overgeslagen. Kies een weergave met minder dagen of minder hele-dag-items.`);
      return { hidden: true };
    }

    // "tasks_rollover_view" is the "N pending tasks" summary chip, not a task of its own.
    const ids = visibleEventIds().filter(id => !id.startsWith('tasks_rollover'));
    log(`${ids.length} events in beeld, scannen…`);
    // Source is matched on calendar id (decoded from data-eventid). The destination is matched on its
    // name ("Agenda: <name>" in a chip summary, or a line in the popup); its id is learned from the first hit.
    const srcId = cfg.source.toLowerCase();
    const destName = norm(cfg.dest).toLowerCase();
    // All-day tasks ("tasks_<id>") carry no calendar; tasks shown are always your own.
    const calOf = id => (id.startsWith('tasks_') ? srcId : calIdOf(id));
    const chips = new Map(ids.map(id => [id, chipInfo(id)]));
    const destChip = [...chips.values()].find(c =>
      c.parts.some(p => p.toLowerCase() === destName || p.toLowerCase().endsWith(`: ${destName}`)));
    // A period without any copies in view yet: fall back to the id learned earlier (this run or a previous one),
    // so the quick scan and the search for moved copies still run. A chip in view always wins.
    const { destIds = {} } = await chrome.storage.local.get('destIds');
    let destId = destChip ? calOf(destChip.id) : destIds[destName] || null;
    // Unless the diagnostic log is on, chips are checked before opening: copies in the destination and
    // excluded titles need no popup. Destination chips are only opened for slots a source still needs.
    const quick = !cfg.verbose && !!destId;
    const destSigs = new Map(quick ? ids.filter(id => calOf(id) === destId).map(id => [destSigOf(chips.get(id)), id]) : []);
    const updates = [];
    const prefixes = (cfg.exclude || '').split(/[\n,]/).map(s => norm(s).toLowerCase()).filter(Boolean);
    const destLater = [];
    let skippedUnopened = 0;
    let preCopied = 0;
    let noPrint = 0;
    const descChanged = [];
    const pairedCopies = new Set();
    const checkedDays = new Set();
    const items = [];
    // Popups the scan will open per chip, decided from the chips the same way as the loop below (an estimate).
    const due = c => cfg.descMode === 'always' || (cfg.descMode === 'weekly' && Date.now() - (store.checked[c.date] || 0) > 7 * DAY);
    const units = ids.map(id => {
      const calId = calOf(id);
      const c = chips.get(id);
      if (!calId || (calId !== srcId && destId && calId !== destId)) return cfg.verbose ? 1 : 0;
      if (!quick) return 1;
      if (calId === destId || (c.title && prefixes.some(p => c.title.toLowerCase().startsWith(p)))) return 0;
      const copyId = chipCopied(c, destSigs);
      if (copyId) {
        if (!due(c)) return 0;
        const known = store.index[markerOf(id)];
        return known?.copy === copyId && known.fp && (known.ms || !srcIdOf(id)) ? 1 : 2;
      }
      const kind = calId === srcId && kindOf({ id, chip: c.parts.join(', ') });
      return kind && !cfg[KINDS[kind].opt] ? 0 : 1;
    });
    for (const [n, id] of ids.entries()) {
      if (stopRequested) break;
      scanEta(units.slice(n).reduce((a, b) => a + b, 0) * avgS('open'));
      setBadge(`${periodTag}scannen ${n + 1}/${ids.length}`);
      const o0 = opened;
      const t0 = Date.now();
      try {
        const calId = calOf(id);
        const skip = !calId || (calId !== srcId && destId && calId !== destId);
        if (skip) skippedUnopened++;
        if (skip && !cfg.verbose) continue;
        const c = chips.get(id);
        if (quick && calId === destId) { destLater.push(id); continue; }
        if (quick && calId === srcId && c.title && prefixes.some(p => c.title.toLowerCase().startsWith(p))) {
          items.push({ id, calId, cal: 'excluded', title: c.title, when: c.slot.replace('|', ' '), pre: true });
          continue;
        }
        const copyId = quick && calId === srcId && chipCopied(c, destSigs);
        if (copyId) {
          preCopied++;
          pairedCopies.add(copyId);
          // Fill the local index from what's in view (no popup needed), so every browser learns the source ids.
          const sid = srcIdOf(id);
          const known0 = store.index[markerOf(id)];
          if (sid && (known0?.copy !== copyId || known0.src !== sid)) {
            store.index[markerOf(id)] = known0?.copy === copyId ? { ...known0, src: sid, t: Date.now() } : { copy: copyId, src: sid, t: Date.now() };
          }
          // Description check: always, or per day once every 7 days. The copy's fingerprint comes from the
          // local index when it knows this copy; otherwise from the copy's own marker line.
          if (cfg.descMode === 'always' || (cfg.descMode === 'weekly' && Date.now() - (store.checked[c.date] || 0) > 7 * DAY)) {
            checkedDays.add(c.date);
            const src = await openBubble(id);
            const { isDest, ...info } = src ? readBubble(src, cfg) : {};
            const srcDesc = info.desc;
            await closeBubble();
            const known = store.index[markerOf(id)];
            // The index spares opening the copy only when it knows the copy's marker line carries the source id.
            let print = known?.copy === copyId && (known.ms || !sid) ? known.fp : null;
            let noSrc = false;
            let cp = true;
            if (src && !print) {
              cp = await openBubble(copyId);
              const m = cp && markerLineOf(readBubble(cp, cfg).desc);
              await closeBubble();
              if (m?.[1]) {
                print = 'd' + m[1];
                noSrc = !!sid && !m[2];
                store.index[markerOf(id)] = { fp: print, copy: copyId, src: sid, ms: !!m[2], t: Date.now() };
              }
            }
            if (!src || !cp) log(`⚠️ ${c.title}: beschrijving niet te vergelijken (popup opent niet)`);
            else if ((!print || noSrc) && !cfg.updateMoved) noPrint++;
            // No fingerprint (copy from before 0.30) or no source id (before 0.34) counts as changed,
            // so old copies get replaced once.
            else if (!print || noSrc || print !== fingerprintOf(srcDesc)) {
              const it = { id, calId, cal: 'source', chip: c.parts.join(', '), loc: c.loc, ...info, descOnly: true, noPrint: !print || noSrc,
                hits: [{ id: copyId, key: null, text: c.slot.replace('|', ' ') }] };
              if ((it.kind = kindOf(it))) it.copyTitle = copyTitleOf(it);
              descChanged.push(it);
            }
          }
          // Option A: the location is on the chip, so a changed (or room-only) location is synced to the copy.
          const old = chips.get(copyId).loc;
          if (c.loc !== old && !kindOf({ id, chip: c.parts.join(', ') })) {
            updates.push({ id: copyId, cal: 'update', title: c.title, when: c.slot.replace('|', ' '), loc: c.loc, oldLoc: old });
          }
          continue;
        }
        // A type that is switched off (working location, out of office, …) shows on its chip: no popup needed.
        const kind = quick && calId === srcId && kindOf({ id, chip: c.parts.join(', ') });
        if (kind && !cfg[KINDS[kind].opt]) {
          items.push({ id, calId, cal: kind, kind, title: c.title, copyTitle: copyTitleOf({ kind, title: c.title }), when: c.slot.replace('|', ' '), pre: true });
          continue;
        }
        const chip = norm(chipById(id)?.innerText).slice(0, 60);
        const d = await openBubble(id);
        if (!d) { log(`⚠️ event kon niet geopend worden, overgeslagen${cfg.verbose ? `: "${chip}" · ${rawIdOf(id)}` : ''}`); continue; }
        const { isDest, ...info } = readBubble(d, cfg);
        const cal = calId === srcId ? 'source' : isDest ? 'dest' : 'other';
        if (cal === 'dest') destId = calId;
        items.push({ id, calId, cal, chip, skipped: skip, loc: c.loc, ...info });
        await closeBubble();
      } finally {
        timeOpens(o0, t0);
      }
    }
    // Exact check for what's left: open the destination chips in the same date/time slots.
    const slots = new Set(items.filter(i => i.cal === 'source').map(i => chips.get(i.id).slot));
    const sameSlot = destLater.filter(id => slots.has(chips.get(id).slot));
    for (const [n, id] of sameSlot.entries()) {
      if (stopRequested) break;
      scanEta((sameSlot.length - n) * avgS('open'));
      const t0 = Date.now();
      const d = await openBubble(id);
      measure('open', Date.now() - t0);
      if (!d) continue;
      const { isDest, ...info } = readBubble(d, cfg);
      items.push({ id, calId: destId, cal: 'dest', chip: '', ...info });
      await closeBubble();
    }
    if (stopRequested) {
      log(`⏹️ Gestopt tijdens scan (${items.length}/${ids.length} gescand), hier niets gekopieerd.`);
      return {};
    }
    if (destId && destIds[destName] !== destId) await chrome.storage.local.set({ destIds: { ...destIds, [destName]: destId } });
    log(`${skippedUnopened} overgeslagen zonder openen (andere agenda's) · doel-ID: ${destId || 'nog niet gezien'}`);
    if (quick) log(`Zonder openen: ${preCopied} al gekopieerd · ${items.filter(i => i.pre && i.cal === 'excluded').length} uitgesloten · ` +
      `${items.filter(i => i.pre && i.kind).length} niet aangevinkte typen · ${destLater.length} in doel`);
    if (!preCopied && !items.some(i => i.cal === 'source' || i.cal === 'excluded')) log(`⚠️ Geen events van bron "${cfg.source}" in beeld. Is de bronagenda uitgevinkt, of klopt het agenda-ID niet?`);

    for (const i of items) {
      if (i.cal === 'source' && prefixes.some(p => i.title.toLowerCase().startsWith(p))) i.cal = 'excluded';
      // Tasks, out of office and focus time have no "Copy to"; they are recreated as a new event.
      // Recognised by id / the label on the chip.
      else if (i.cal === 'source' && (i.kind = kindOf(i))) {
        if (!cfg[KINDS[i.kind].opt]) i.cal = i.kind;
        i.copyTitle = copyTitleOf(i);
        i.key = keyOf(i.copyTitle, i.when); // the copy carries the prefix, so compare on that
      }
    }
    const destKeys = new Set(items.filter(i => i.cal === 'dest').map(i => i.key));
    const sources = items.filter(i => i.cal === 'source');
    // Shared meetings show up once per visible calendar; copy each title+time only once.
    const seen = new Set(destKeys);
    let todo = sources.filter(i => !seen.has(i.key) && seen.add(i.key));
    const alreadyCopied = sources.length - todo.length + preCopied;
    // No copy at this title+time: look the marker up, a copy elsewhere means the original was moved or resized.
    // Not updated automatically yet: reported, and no second copy is made.
    const changed = [...descChanged];
    if (checkedDays.size) log(`🔎 Beschrijvingen gecontroleerd voor ${checkedDays.size} dag(en)${cfg.descMode === 'weekly' ? ' (langer dan 7 dagen niet gedaan)' : ''}`);
    if (descChanged.length || noPrint) {
      for (const c of descChanged) {
        log(c.noPrint ? `🏷️ ${c.copyTitle || c.title} · ${c.when}: copy zonder vingerafdruk of bron-ID, wordt vervangen.`
          : `📝 ${c.copyTitle || c.title} · ${c.when}: beschrijving van het origineel is gewijzigd${cfg.updateMoved ? '' : ', pas de copy zelf aan'}.`);
      }
      if (noPrint) log(`ℹ️ ${noPrint} copie(s) zonder vingerafdruk of bron-ID (oudere versie), niet vervangen.`);
    }
    if (todo.length && destId && home.path) {
      for (const [n, i] of todo.entries()) {
        if (stopRequested) break;
        scanEta((todo.length - n) * avgS('search'));
        setBadge(`${periodTag}zoeken ${n + 1}/${todo.length}`);
        const busy = showBusy(`copy zoeken: ${i.copyTitle || i.title}`);
        const t0 = Date.now();
        let hits;
        try {
          hits = await findByMarker(markerOf(i.id), destId);
          await backToPeriod(true);
        } finally {
          busy();
        }
        measure('search', Date.now() - t0);
        if (hits === null) throw new Fatal('Zoekresultaten van Calendar verschijnen niet. Gestopt.');
        // Calendar search lags behind fresh events: also read the marker of same-title copies in view.
        if (!hits.length) {
          for (const id of ids.filter(id => calOf(id) === destId && chips.get(id).title === (i.copyTitle || i.title))) {
            const d = await openBubble(id);
            const line = d && markerLineOf(readBubble(d, cfg).desc)?.[0];
            await closeBubble();
            if (line?.split(' ')[0].toLowerCase() === markerOf(i.id)) hits.push({ id, key: null, text: chips.get(id).slot.replace('|', ' ') });
          }
        }
        if (hits.length) changed.push({ ...i, hits });
      }
      todo = todo.filter(i => !changed.some(c => c.id === i.id));
      for (const c of changed.filter(c => !c.descOnly)) {
        const fix = cfg.updateMoved && c.hits.length === 1;
        log(c.hits.length === 1
          ? `🔀 ${c.copyTitle || c.title} · ${c.when}: copy staat op ${c.hits[0].text}. Verplaatst of gewijzigd${fix ? '' : ', pas de copy zelf aan'}.`
          : `⚠️ ${c.copyTitle || c.title} · ${c.when}: ${c.hits.length} copies met dezelfde marker (${c.hits.map(h => h.text).join('; ')}), handel zelf af.`);
        // Updating the copy goes through the normal to-do list (limit, dry run, stop).
        if (fix) todo.push({ ...c, cal: 'move', hit: c.hits[0] });
      }
    } else if (todo.length) log('⚠️ Niet gezocht naar verplaatste copies (doel-ID of periode onbekend).');
    // Copies in view whose original isn't (moved out of view, or deleted): look the original up by the source id
    // from the index or the copy's marker line. Found: the copy is updated now, wherever the original went.
    // Calendar can't open it: "(verwijderd) " goes in front of the copy's title; a copy is never deleted for this.
    if (quick && destId && home.path && !stopRequested) {
      const paired = new Set([...pairedCopies, ...changed.flatMap(c => c.hits.map(h => h.id))]);
      const srcKeys = new Set(sources.map(i => i.key));
      for (const i of items) if (i.cal === 'dest' && srcKeys.has(i.key)) paired.add(i.id);
      const inView = new Set(ids.filter(x => calOf(x) === srcId).map(srcIdOf).filter(Boolean));
      const lonely = destLater.filter(id => !paired.has(id) && !store.foreign[id] && !norm(chipById(id)?.innerText).includes(GONE.trim()));
      // Known source in view: nothing to do; known source elsewhere: a lookup; unknown: open the copy first.
      const lonelyCost = id => {
        const src = Object.values(store.index).find(v => v.copy === id && v.src)?.src;
        return src ? (inView.has(src) ? 0 : avgS('lookup')) : avgS('open');
      };
      for (const [n, id] of lonely.entries()) {
        if (stopRequested) break;
        scanEta(lonely.slice(n).reduce((t, x) => t + lonelyCost(x), 0));
        setBadge(`${periodTag}originelen zoeken ${n + 1}/${lonely.length}`);
        const c = chips.get(id);
        const title = c.parts[1] || c.title;
        const slot = c.slot.replace('|', ' ');
        let src = Object.values(store.index).find(v => v.copy === id && v.src)?.src;
        if (!src) {
          const d = await openBubble(id);
          const m = d && markerLineOf(readBubble(d, cfg).desc);
          await closeBubble();
          if (!d) continue;
          if (!m) { store.foreign[id] = Date.now(); continue; }
          // Tasks and working locations have no source id to look up.
          if (!m[2] && !Object.values(KINDS).some(k => title.toLowerCase().startsWith(k.prefix.toLowerCase()))) {
            log(`ℹ️ ${title} · ${slot}: origineel niet in beeld; oude copy zonder bron-ID, niet op te zoeken.`);
          }
          if (!m[2]) continue;
          src = m[2];
        }
        if (inView.has(src)) continue;
        const busy = showBusy(`origineel zoeken: ${title}`);
        const t0 = Date.now();
        let found;
        try {
          found = await findOriginal(src, cfg);
          await backToPeriod(true);
        } finally {
          busy();
        }
        measure('lookup', Date.now() - t0);
        const hit = { id, key: dateKeyOf(parseDate(c.date)), text: slot };
        if (found === 'gone') {
          log(`🗑️ ${title} · ${slot}: origineel bestaat niet meer, copy krijgt "${GONE.trim()}" voor de titel.`);
          todo.push({ id, cal: 'gone', title, when: slot });
        } else if (found) {
          const it = { ...found.item, hits: [hit] };
          changed.push(it);
          log(`🔀 ${it.copyTitle || it.title} · ${slot}: origineel staat nu op ${it.when}${cfg.updateMoved ? '' : ', pas de copy zelf aan'}.`);
          if (cfg.updateMoved) todo.push({ ...it, cal: 'move', hit, orphanHome: found.home });
        } else log(`⚠️ ${title} · ${slot}: origineel niet in beeld en niet op te zoeken, niets gedaan.`);
      }
    }
    // A changed description: replace the copy ("Copy to" carries the formatted text along).
    if (cfg.updateMoved) todo.push(...descChanged.map(c => ({ ...c, cal: 'replace', hit: c.hits[0] })));
    todo.push(...updates);
    const count = cal => items.filter(i => i.cal === cal).length;
    log(`Bron: ${sources.length + preCopied} · al gekopieerd/dubbel: ${alreadyCopied} · doel: ${quick ? destLater.length : destKeys.size} · uitgesloten: ${count('excluded')} · nieuw aan te maken: ${todo.filter(i => i.cal === 'source').length} · niet aangevinkte typen: ${Object.keys(KINDS).map(count).reduce((a, b) => a + b)} · overig: ${count('other')}${updates.length ? ` · locatie bijwerken: ${updates.length}` : ''}${changed.length ? ` · verplaatst/gewijzigd: ${changed.length}` : ''}`);
    if (cfg.limit > 0 && todo.length > cfg.limit) {
      todo = todo.slice(0, cfg.limit);
      log(`Limiet: eerste ${cfg.limit} worden gekopieerd.`);
    }

    if (cfg.dryRun) {
      for (const i of items) {
        const fromPopup = i.recurring && startFromWhen(i.when);
        const start = i.recurring && (fromPopup || instanceStart(i.id));
        const series = i.recurring
          ? ` · ↻ ${start ? `${start.date.toLocaleString()} (uit ${fromPopup ? 'popup' : 'ID'})` : 'datum onbekend!'}` : '';
        log(`  [${i.cal}${i.kind && i.cal === 'source' ? ` ${KINDS[i.kind].icon}` : ''}]${todo.includes(i) ? ' ➜' : ''} ${i.copyTitle || i.title} · ${i.when} · ${i.calId || '?'}${series}`);
        if (cfg.verbose) {
          log(`      id: ${rawIdOf(i.id)}${i.skipped ? ' · (normaal overgeslagen zonder openen)' : ''}`);
          log(`      blokje: "${i.chip}"`);
          log(`      popup: ${i.lines.join(' | ')}`);
          log(`      knoppen: ${i.buttons.join(', ')}`);
        }
      }
      for (const m of todo.filter(i => i.cal === 'move')) log(`  [🔀 bijwerken] ➜ ${m.copyTitle || m.title}: ${m.hits[0].text} → ${m.when}`);
      for (const m of todo.filter(i => i.cal === 'replace')) log(`  [📝 vervangen] ➜ ${m.copyTitle || m.title} · ${m.when}`);
      for (const m of todo.filter(i => i.cal === 'gone')) log(`  [🗑️ markeren] ➜ ${m.title} · ${m.when}`);
      for (const u of todo.filter(i => i.cal === 'update')) log(`  [📍 locatie] ➜ ${u.title} · ${u.when}: "${u.oldLoc || '-'}" → "${u.loc || '-'}"`);
      log(`🔍 Zou ${todo.length} event(s) kopiëren of bijwerken (➜). Zet proefdraai uit om het echt te doen.`);
      return { toDo: todo.length, updates: todo.filter(i => i.cal === 'update').length, moves: todo.filter(i => i.cal === 'move' || i.cal === 'replace').length, newOnes: todo.filter(i => i.kind).length, alreadyCopied,
        gone: todo.filter(i => i.cal === 'gone').length, excluded: count('excluded'), changed: changed.length, checkedDays: [] };
    }

    let done = 0;
    let updated = 0;
    let moved = 0;
    let marked = 0;
    const freshDays = new Set();
    let failed = 0;
    let uncopyable = 0;
    let halted = false;
    plan(todo);
    for (const [n, item] of todo.entries()) {
      if (stopRequested) { log('⏹️ Gestopt'); halted = true; break; }
      setBadge(`${periodTag}${n + 1}/${todo.length} · ${item.copyTitle || item.title}`);
      const t1 = Date.now();
      const took = k => { measure(k, Date.now() - t1); plan(todo.slice(n + 1)); };
      const first = item === todo[0];
      try {
        await backToPeriod();
        if (item.cal === 'gone') {
          await markGone(item);
          marked++;
          took('gone');
          log(`🗑️ ${item.title}: copy gemarkeerd met "${GONE.trim()}"`);
          continue;
        }
        if (item.cal === 'move' || item.cal === 'replace') {
          // An original found outside the view: work from its day view, then come back.
          const back = home;
          if (item.orphanHome) home = item.orphanHome;
          let replaced;
          try {
            replaced = item.cal === 'replace' ? await replaceCopy(item, cfg, destId) : await updateCopy(item, cfg, destId);
          } finally {
            home = back;
          }
          if (item.orphanHome) await backToPeriod(true);
          moved++;
          took(replaced ? 'replace' : 'move');
          log(replaced ? `📝 ${item.copyTitle || item.title} · ${item.when}: copy vervangen`
            : `🔀 ${item.copyTitle || item.title}: copy bijgewerkt naar ${item.when}`);
          continue;
        }
        if (item.cal === 'update') {
          await updateLocation(item);
          updated++;
          took('update');
          log(`📍 ${item.title} · ${item.when}: locatie "${item.loc || '-'}"`);
          continue;
        }
        remember(item, await (item.kind ? copyAsNew : copyEvent)(item, cfg, destId));
        destKeys.add(item.key);
        // A fresh copy carries the current fingerprint: its day needn't be checked next run (see below).
        if (chips.get(item.id)?.date) freshDays.add(chips.get(item.id).date);
        done++;
        took('copy');
        log(`✅ ${item.title} · ${item.when}`);
      } catch (e) {
        if (e instanceof NotInMenu && !first) {
          uncopyable++;
          log(`⏭️ ${item.title}: niet kopieerbaar (geen "Kopiëren naar" in het menu), overgeslagen`);
        } else {
          failed++;
          log(`❌ ${item.title}: ${e.message}`);
        }
        // A missing "Copy to" on the first event means a wrong name or no write access; later it's
        // usually an uncopyable item (working location, out of office), so skip and continue.
        if (e instanceof Fatal && !(e instanceof NotInMenu && !first)) { halted = true; break; }
        await closeBubble();
      }
      await sleep(cfg.delay);
    }
    log(`Klaar: ${done} gekopieerd${updated ? `, ${updated} locatie(s) bijgewerkt` : ''}${moved ? `, ${moved} copie(s) bijgewerkt` : ''}${marked ? `, ${marked} gemarkeerd als verwijderd` : ''} (${todo.length} te doen).`);
    return { done, updated, moved, marked, gone: todo.filter(i => i.cal === 'gone').length, toDo: todo.length, updates: todo.filter(i => i.cal === 'update').length, moves: todo.filter(i => i.cal === 'move' || i.cal === 'replace').length, newOnes: todo.filter(i => i.kind).length,
      alreadyCopied, excluded: count('excluded'), changed: changed.length, uncopyable, failed, error: halted && !stopRequested,
      // Days with fresh copies count as checked, unless they already have a date: then older copies there are
      // still due on their own schedule.
      checkedDays: halted || stopRequested ? [] : [...checkedDays, ...[...freshDays].filter(d => !store.checked[d])] };
  }

  // Calendar names from the sidebar checkboxes ("My calendars" / "Mijn agenda's" etc.).
  function calendarBoxes() {
    const boxes = [];
    for (const el of document.querySelectorAll('input[type="checkbox"], [role="checkbox"]')) {
      if (!visible(el) || el.getBoundingClientRect().left > 400) continue;
      const name = norm(el.getAttribute('aria-label') || el.closest('[role="listitem"], li')?.innerText);
      const checked = el.matches('input') ? el.checked : el.getAttribute('aria-checked') === 'true';
      if (name && name.length < 100) boxes.push({ name, checked });
    }
    return boxes;
  }
  const listCalendars = () => [...new Set(calendarBoxes().map(b => b.name))];

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === 'listCalendars') {
      const calIds = [...new Set(visibleEventIds().map(calIdOf).filter(Boolean))];
      return void sendResponse({ names: listCalendars(), calIds });
    }
    if (msg.type === 'start') return void sendResponse({ started: startRun(msg.cfg) });
    sendResponse({ ok: true });
  });

  // Returns false when a run is already going in this tab.
  function startRun(cfg) {
    if (running) return false;
    running = true;
    setBadge('starten…');
    run(cfg)
      .catch(e => log(`❌ ${e.message}`))
      .finally(() => { running = false; setBadge(''); log('■'); });
    return true;
  }

  // Test mode: window.postMessage({ copycal: 'start', dryRun, limit, slow, ahead }) runs with the saved settings;
  // only those four can be overridden. { copycal: 'stop' } pulls the brake.
  window.addEventListener('message', async e => {
    if (e.source !== window || !testMode || !e.data?.copycal) return;
    if (e.data.copycal === 'stop') return emergencyStop();
    if (e.data.copycal !== 'start') return;
    // Same defaults as the popup, for settings that were never saved.
    const cfg = { exclude: '', limit: 1, delay: 1000, dryRun: true, slow: false, descMode: 'weekly', updateMoved: true, ahead: 5,
      copyTasks: true, copyOoo: true, copyFocus: true, copyWorkloc: true, ...await chrome.storage.sync.get(null) };
    for (const k of ['dryRun', 'limit', 'slow', 'ahead', 'descMode', 'updateMoved']) if (k in e.data) cfg[k] = e.data[k];
    cfg.verbose = false;
    console.info(`[CopyCal] testmodus: start (proefdraai=${cfg.dryRun}, limiet=${cfg.limit})`);
    startRun(cfg);
  });
})();
