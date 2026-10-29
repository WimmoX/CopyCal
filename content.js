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
    dontSend: /^(don't send|do not send|niet verzenden|niet versturen)$/i,
    close: /^(close|sluiten)$/i,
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

  // Small version badge, so the loaded version is visible in app windows without a toolbar.
  document.getElementById('copycal-badge')?.remove();
  const badge = document.createElement('div');
  badge.id = 'copycal-badge';
  badge.style.cssText = 'position:fixed;left:8px;bottom:8px;z-index:2147483647;pointer-events:none;' +
    'font:11px system-ui,sans-serif;padding:2px 6px;border-radius:8px;background:#444;color:#fff;opacity:.55';
  const setBadge = state => {
    badge.textContent = state ? `⏹ Stop CopyCal (${state})` : `CopyCal ${VERSION}`;
    badge.style.pointerEvents = state ? 'auto' : 'none';
    badge.style.cursor = state ? 'pointer' : '';
    badge.style.background = state ? '#c62828' : '#444';
    badge.style.opacity = state ? '1' : '.55';
    badge.style.fontSize = state ? '14px' : '11px';
  };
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

  function log(line) {
    logLines.push(line);
    logLines = logLines.slice(-300);
    chrome.storage.local.set({ log: logLines, running });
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
    const [datePart, timePart = ''] = when.toLowerCase().split('⋅');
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

  async function openBubble(id) {
    await whileHidden();
    await closeBubble();
    const chip = chipById(id);
    if (!chip) return null;
    realClick(chip);
    const d = await waitFor(() => { const b = bubble(); return b && norm(b.innerText) ? b : null; }, 5000);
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

  // The editor must show the original's day number and start time; a copied series once landed in 1983.
  // The editor lies on top of the (still rendered) calendar grid, so never search the whole page:
  // walk up from the Save button to the first container holding the editor's date and time fields.
  function editorRoot() {
    const save = findIn(document, RE.save);
    for (let n = save?.parentElement; n && n !== document.body; n = n.parentElement) {
      const text = [...n.querySelectorAll('input, button, [role="button"], [role="combobox"]')]
        .map(el => norm(el.value ?? '') || label(el)).join(' | ');
      if (/\b(19|20)\d{2}\b/.test(text) && /\d{1,2}:\d{2}/.test(text) && !n.querySelector('[data-eventid]')) return n;
    }
    return null;
  }

  function editorMatches(when) {
    const [datePart, timePart = ''] = when.split('⋅');
    const day = datePart.match(/\b(\d{1,2})\b/)?.[1];
    const time = timePart.match(/(\d{1,2}):(\d{2})/);
    const root = editorRoot();
    if (!root) return { ok: false, dayOk: false, timeOk: false };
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

  // Tasks, out of office and focus time have no "Copy to": create a new event in the destination with the task's title, time and description.
  async function copyAsNew(item, cfg, destId) {
    const start = startFromWhen(item.when);
    if (!start) throw new Fatal('Datum van de taak onbekend. Niet gekopieerd.');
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
    const lang = document.documentElement.lang || navigator.language;
    const fmtDate = d => new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', year: 'numeric' }).format(d);
    const fmtTime = d => new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit' }).format(d);
    const allDay = field(FIELD.allDay);
    if (start.allDay) {
      if (allDay && !allDay.checked) { await step(allDay, 'hele dag'); await sleep(500); }
      await typeInto(field(FIELD.startDate), fmtDate(start.date), 'datum');
    } else {
      const t = [...item.when.split('⋅')[1].matchAll(/(\d{1,2}):(\d{2})/g)];
      const end = new Date(start.date);
      if (t[1]) {
        end.setHours(Number(t[1][1]), Number(t[1][2]));
        if (end <= start.date) end.setDate(end.getDate() + 1); // past midnight
      } else end.setMinutes(end.getMinutes() + 30);
      await typeInto(field(FIELD.startDate), fmtDate(start.date), 'datum');
      await typeInto(field(FIELD.startTime), fmtTime(start.date), 'begintijd');
      await typeInto(field(FIELD.endTime), fmtTime(end), 'eindtijd');
      await typeInto(field(FIELD.endDate), fmtDate(end), 'einddatum');
    }
    const desc = field(FIELD.desc, '[role="textbox"]');
    if (item.desc && desc) {
      realClick(desc);
      desc.focus();
      document.execCommand('insertText', false, item.desc);
      log(`  ✎ beschrijving: ${item.desc.length} tekens`);
    }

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

    if (slow) await sleep(3000);
    const check = editorMatches(item.when);
    if (!check.ok || field(FIELD.title)?.value !== item.copyTitle) {
      throw new Fatal('Editor toont niet de titel/dag/tijd van de taak. Niet opgeslagen; sluit de editor zonder opslaan.');
    }
    if (stopRequested) throw new Fatal('Gestopt vóór opslaan; de editor staat nog open, sluit hem zonder op te slaan.');
    await step(findIn(document, RE.save), 'opslaan');
    if (!(await confirmSave())) throw new Fatal('Na opslaan een onbekende melding, of de editor sluit niet. Gestopt.');
    if (destId && !(await waitFor(() => findCopy(item.copyTitle || item.title, destId), 5000))) {
      throw new Fatal('Opgeslagen, maar de kopie staat niet in beeld in de doelagenda. Gestopt; kijk waar hij is beland.');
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
      if (cfg.stripGuests) await stripGuests();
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
    if (destId && !(await waitFor(() => findCopy(item.copyTitle || item.title, destId), 5000))) {
      throw new Fatal('Opgeslagen, maar de kopie staat niet in beeld in de doelagenda. Gestopt; kijk waar hij is beland.');
    }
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

  // Language-neutral attributes first; the text pattern is a fallback.
  const hiddenEventButtons = () => [...new Set([
    ...document.querySelectorAll('[data-opens-day-overview][data-stacked-layout-chip]'),
    ...[...document.querySelectorAll('[role="button"], button')].filter(b => /^(\+\s*\d+|nog \d+|\d+ more)$/i.test(norm(b.innerText))),
  ])].filter(visible);

  async function run(cfg) {
    const t0 = Date.now();
    running = true;
    stopRequested = false;
    slow = !!cfg.slow;
    logLines = [];
    log(`▶️ CopyCal ${VERSION} start ${cfg.dryRun ? '(proefdraai)' : ''} → doel: "${cfg.dest}"`);

    // A hidden destination hides earlier copies: no duplicate check and no verification after saving.
    const destBox = calendarBoxes().find(b => b.name === norm(cfg.dest));
    if (!destBox) {
      log(`⚠️ Doelagenda "${cfg.dest}" niet in de zijbalk gevonden (ingeklapt?). Kan niet controleren of hij aangevinkt is.`);
    } else if (!destBox.checked) {
      log(`⛔ Doelagenda "${cfg.dest}" is uitgevinkt. Vink hem aan in de zijbalk, anders worden kopieën dubbel gemaakt.`);
      showSummary('⛔ CopyCal niet gestart', [`Doelagenda "${cfg.dest}" is uitgevinkt.`, 'Vink hem aan in de zijbalk en start opnieuw.'], 8);
      return;
    }

    // "+3 more" hides events (month view, crowded all-day row): they would be skipped, and hidden copies
    // in the destination would get copied twice.
    const more = hiddenEventButtons();
    if (more.length) {
      log(`⛔ ${more.length}× "${label(more[0])}" in beeld: er zijn verborgen afspraken. Kies de weekweergave (of een dag met minder hele-dag-items).`);
      showSummary('⛔ CopyCal niet gestart', [`${more.length} dag(en) met verborgen afspraken ("${label(more[0])}").`,
        'Kies de weekweergave en start opnieuw.'], 12);
      return;
    }

    const ids = visibleEventIds();
    log(`${ids.length} events in beeld, scannen…`);
    // Source is matched on calendar id (decoded from data-eventid). The destination is matched on its
    // name in the popup (that name is also what "Copy to" shows); its id is learned from the first hit.
    const srcId = cfg.source.toLowerCase();
    let destId = null;
    let skippedUnopened = 0;
    const items = [];
    for (const id of ids) {
      if (stopRequested) break;
      // All-day tasks ("tasks_<id>") carry no calendar; tasks shown are always your own.
      const calId = id.startsWith('tasks_') ? srcId : calIdOf(id);
      const skip = !calId || (calId !== srcId && destId && calId !== destId);
      if (skip) skippedUnopened++;
      if (skip && !cfg.verbose) continue;
      const chip = norm(chipById(id)?.innerText).slice(0, 60);
      const d = await openBubble(id);
      if (!d) { log(`⚠️ event kon niet geopend worden, overgeslagen${cfg.verbose ? `: "${chip}" · ${rawIdOf(id)}` : ''}`); continue; }
      const { isDest, ...info } = readBubble(d, cfg);
      const cal = calId === srcId ? 'source' : isDest ? 'dest' : 'other';
      if (cal === 'dest') destId = calId;
      items.push({ id, calId, cal, chip, skipped: skip, ...info });
      await closeBubble();
    }
    if (stopRequested) {
      log(`⏹️ Gestopt tijdens scan (${items.length}/${ids.length} gescand), niets gekopieerd.`);
      showSummary('⏹️ CopyCal gestopt', [`Tijdens het scannen (${items.length}/${ids.length}), niets gekopieerd.`]);
      return;
    }
    log(`${skippedUnopened} overgeslagen zonder openen (andere agenda's, taken, werklocaties) · doel-ID: ${destId || 'nog niet gezien'}`);
    if (!items.some(i => i.cal === 'source')) log(`⚠️ Geen events van bron "${cfg.source}" in beeld. Is de bronagenda uitgevinkt, of klopt het agenda-ID niet?`);

    const prefixes = (cfg.exclude || '').split(/[\n,]/).map(s => norm(s).toLowerCase()).filter(Boolean);
    for (const i of items) {
      if (i.cal === 'source' && prefixes.some(p => i.title.toLowerCase().startsWith(p))) i.cal = 'excluded';
      // Tasks, out of office and focus time have no "Copy to"; they are recreated as a new event.
      // Recognised by id / the label on the chip.
      else if (i.cal === 'source' && (i.kind = kindOf(i))) {
        if (!cfg[KINDS[i.kind].opt]) i.cal = i.kind;
        i.copyTitle = copyTitleOf(i);
        i.key = keyOf(i.copyTitle, i.when); // the copy carries the prefix, so compare on that
      }
      else if (i.cal === 'source' && i.recurring && cfg.skipRecurring) i.cal = 'source ↻';
    }
    const destKeys = new Set(items.filter(i => i.cal === 'dest').map(i => i.key));
    const sources = items.filter(i => i.cal === 'source');
    // Shared meetings show up once per visible calendar; copy each title+time only once.
    const seen = new Set(destKeys);
    let todo = sources.filter(i => !seen.has(i.key) && seen.add(i.key));
    const count = cal => items.filter(i => i.cal === cal).length;
    log(`Bron: ${sources.length} · al gekopieerd/dubbel: ${sources.length - todo.length} · doel: ${destKeys.size} · uitgesloten: ${count('excluded')} · nieuw aan te maken: ${sources.filter(i => i.kind).length} · niet aangevinkte typen: ${Object.keys(KINDS).map(count).reduce((a, b) => a + b)} · reeksen overgeslagen: ${count('source ↻')} · overig: ${count('other')}`);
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
      log(`🔍 Zou ${todo.length} event(s) kopiëren (➜). Zet proefdraai uit om echt te kopiëren.`);
      showSummary('🔍 Proefdraai klaar', [
        `➜ Te kopiëren: ${todo.length}${todo.some(i => i.kind) ? ` (waarvan ${todo.filter(i => i.kind).length} als nieuwe afspraak)` : ''}`,
        `⏭️ Al gekopieerd: ${sources.length - todo.length}`,
        `🚫 Uitgesloten: ${count('excluded')}`,
        `⏱️ Duur: ${duration(t0)}`,
      ]);
      return;
    }

    let done = 0;
    let failed = 0;
    let uncopyable = 0;
    let halted = false;
    for (const item of todo) {
      if (stopRequested) { log('⏹️ Gestopt'); halted = true; break; }
      const first = item === todo[0];
      try {
        await (item.kind ? copyAsNew : copyEvent)(item, cfg, destId);
        destKeys.add(item.key);
        done++;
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
    log(`Klaar: ${done}/${todo.length} gekopieerd.`);
    const title = stopRequested ? '⏹️ CopyCal gestopt' : halted ? '❌ CopyCal gestopt na een fout'
      : failed ? '⚠️ CopyCal klaar, met fouten' : '✅ CopyCal voltooid!!';
    showSummary(title, [
      `✅ Gekopieerd: ${done}/${todo.length}${todo.some(i => i.kind) ? ` (waarvan ${todo.filter(i => i.kind).length} als nieuwe afspraak)` : ''}`,
      `⏭️ Al gekopieerd: ${sources.length - todo.length}`,
      `🚫 Uitgesloten: ${count('excluded')}`,
      ...(uncopyable ? [`⏭️ Niet kopieerbaar: ${uncopyable}`] : []),
      ...(failed ? [`❌ Mislukt: ${failed}`] : []),
      `⏱️ Duur: ${duration(t0)}`,
    ], halted || failed ? 12 : 8);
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
    if (msg.type === 'start' && !running) {
      setBadge('bezig…');
      run(msg.cfg)
        .catch(e => log(`❌ ${e.message}`))
        .finally(() => { running = false; setBadge(''); log('■'); });
    } else if (msg.type === 'stop') {
      emergencyStop();
    }
    sendResponse({ ok: true });
  });
})();
