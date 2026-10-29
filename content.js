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
  };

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
  const chipById = id => [...document.querySelectorAll(`[data-eventid="${CSS.escape(id)}"]`)].find(visible);

  // data-eventid looks like base64("<eventId> <calendarId>"); returns the calendar part, or null if it isn't.
  function calIdOf(eventId) {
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
    await closeBubble();
    const chip = chipById(id);
    if (!chip) return null;
    realClick(chip);
    const d = await waitFor(() => { const b = bubble(); return b && norm(b.innerText) ? b : null; }, 5000);
    if (d) await sleep(300);
    return d;
  }

  function readBubble(d, cfg) {
    const lines = d.innerText.split('\n').map(norm).filter(Boolean);
    const heading = d.querySelector('[role="heading"]');
    const title = heading ? norm(heading.innerText) : lines[0];
    const when = lines[lines.indexOf(title) + 1] || '';
    const isDest = lines.some(l => l.toLowerCase() === cfg.dest.toLowerCase());
    const recurring = RE.recurring.test(lines[lines.indexOf(title) + 2] || '');
    return { title, when, isDest, recurring, key: `${title}|${when}`.toLowerCase() };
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
  async function typeInto(el, text, what) {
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
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
    el.blur();
    await sleep(500);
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
    if (destId && !(await waitFor(() => findCopy(item.title, destId), 5000))) {
      throw new Fatal('Opgeslagen, maar de kopie staat niet in beeld in de doelagenda. Gestopt; kijk waar hij is beland.');
    }
  }

  async function run(cfg) {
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
      const calId = calIdOf(id);
      if (!calId || (calId !== srcId && destId && calId !== destId)) { skippedUnopened++; continue; }
      const d = await openBubble(id);
      if (!d) { log('⚠️ event kon niet geopend worden, overgeslagen'); continue; }
      const { isDest, ...info } = readBubble(d, cfg);
      const cal = calId === srcId ? 'source' : isDest ? 'dest' : 'other';
      if (cal === 'dest') destId = calId;
      items.push({ id, calId, cal, ...info });
      await closeBubble();
    }
    if (stopRequested) {
      log(`⏹️ Gestopt tijdens scan (${items.length}/${ids.length} gescand), niets gekopieerd.`);
      return;
    }
    log(`${skippedUnopened} overgeslagen zonder openen (andere agenda's, taken, werklocaties) · doel-ID: ${destId || 'nog niet gezien'}`);
    if (!items.some(i => i.cal === 'source')) log(`⚠️ Geen events van bron "${cfg.source}" in beeld. Is de bronagenda uitgevinkt, of klopt het agenda-ID niet?`);

    const prefixes = (cfg.exclude || '').split(/[\n,]/).map(s => norm(s).toLowerCase()).filter(Boolean);
    for (const i of items) {
      if (i.cal === 'source' && prefixes.some(p => i.title.toLowerCase().startsWith(p))) i.cal = 'excluded';
      else if (i.cal === 'source' && i.recurring && cfg.skipRecurring) i.cal = 'source ↻';
    }
    const destKeys = new Set(items.filter(i => i.cal === 'dest').map(i => i.key));
    const sources = items.filter(i => i.cal === 'source');
    // Shared meetings show up once per visible calendar; copy each title+time only once.
    const seen = new Set(destKeys);
    let todo = sources.filter(i => !seen.has(i.key) && seen.add(i.key));
    const count = cal => items.filter(i => i.cal === cal).length;
    log(`Bron: ${sources.length} · al gekopieerd/dubbel: ${sources.length - todo.length} · doel: ${destKeys.size} · uitgesloten: ${count('excluded')} · reeksen overgeslagen: ${count('source ↻')} · overig: ${count('other')}`);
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
        log(`  [${i.cal}]${todo.includes(i) ? ' ➜' : ''} ${i.title} · ${i.when} · ${i.calId || '?'}${series}`);
      }
      log(`🔍 Zou ${todo.length} event(s) kopiëren (➜). Zet proefdraai uit om echt te kopiëren.`);
      return;
    }

    let done = 0;
    for (const item of todo) {
      if (stopRequested) { log('⏹️ Gestopt'); break; }
      const first = item === todo[0];
      try {
        await copyEvent(item, cfg, destId);
        destKeys.add(item.key);
        done++;
        log(`✅ ${item.title} · ${item.when}`);
      } catch (e) {
        log(`❌ ${item.title}: ${e.message}`);
        // A missing "Copy to" on the first event means a wrong name or no write access; later it's
        // usually an uncopyable item (working location, out of office), so skip and continue.
        if (e instanceof Fatal && !(e instanceof NotInMenu && !first)) break;
        await closeBubble();
      }
      await sleep(cfg.delay);
    }
    log(`Klaar: ${done}/${todo.length} gekopieerd.`);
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
