# CopyCal

Chrome extension that copies the work events in the current Google Calendar view into another (personal) calendar. It drives the normal Calendar UI like a macro (event → Options → Copy to → Save), so no OAuth app or Google Cloud project is needed. Works with the English and Dutch Calendar UI. Attendees are never copied; the Meet link is dropped.

## Install

1. `chrome://extensions` → enable **Developer mode**.
2. **Load unpacked** → select this folder.
3. After an update: click reload on the extension card and reload the Calendar tab. The popup header shows the loaded version.

## Use

1. Open Google Calendar, expand the sidebar and make sure the **destination calendar is checked (visible)**. Without it CopyCal can't see earlier copies and stops.
2. Pick a **day, week or custom-days view** (e.g. 5 days) with the events to copy. Month, year, multi-week and schedule views are refused.
3. Open the CopyCal popup:
   - **Source**: calendar ID of the work calendar (usually your work e-mail), or pick it from the list of calendars in view.
   - **Destination**: name as shown in "Copy to", or pick it from the sidebar list.
   - **Skip if title starts with**: one prefix per line (e.g. `#`, `Pauze`, `Roostervrij`).
   - **Also copy**: tasks, out of office, focus time and working locations (each switchable, see below).
   - **Max copies per run**: `0` = no limit.
   - **Periods ahead**: after the period in view, click Calendar's own *next* arrow this many times and run again for each period (default 5); at the end it returns to the start period. The max-copies limit counts over the whole run. A period with hidden events ("+N more") is skipped.
4. Run with **Dry run** first: it opens every event and lists what would be copied (➜).
5. Dry run off → Start. Don't touch the tab while it runs. **Esc**, the badge bottom-left (only shown while running; it shows the period, progress and the estimated time left in the current period, from this run's own timings per kind of work (else those kept locally from earlier runs), shown after the run's first piece of work), or Stop pulls the emergency brake; it never stops halfway through a save.
6. When the run ends, a summary card shows in Calendar and closes itself after a countdown. **Copy log** puts the full log on the clipboard.
7. Keep the Calendar window visible: if it is minimised or its tab is in the background, CopyCal pauses until it's visible again.

Options: **Slow** puts a red outline on every element before clicking, to follow along. **Pause between events** is only the wait after each event; the clicks themselves have their own short waits.

## How it works

- **Which calendar**: every event chip has a `data-eventid` (base64 of `<eventId> <calendarId>`), so events from other calendars are skipped without opening them. Destination events are recognised by their name in the popup; their calendar ID is learned from the first hit.
- **Duplicates**: an event counts as copied when the destination has an event with the same title and the same date/time line. Renamed or moved copies are not recognised.
- **Recurring events** are copied as single events. Google's "Copy to" on a series instance opens the editor with the series start (sometimes 1 Jan 1970) and the recurrence, so CopyCal sets "Does not repeat" and types the instance's date and start time (taken from the event popup, which also covers moved instances).
- **Checks**: before saving, the editor must show the event's day and start time; after saving, the copy must appear in the destination. Otherwise the run stops.
- **Tasks, out of office, focus time, working locations** have no "Copy to". CopyCal recreates them as a plain event via Create → Event → More options, with the destination calendar, title, date/time (or all day) and description. The title gets a prefix (`Taak: `, `Afwezig: `, `Focus: `, `Locatie: `), which is also what the duplicate check compares on. Items marked free (and working locations) are saved as "Free". Recognised by id (`ttb_`/`tasks_` tasks, `_WL_` working locations) or the chip label.
- **Guests and reminders** are always removed in the editor before saving: no invites go out from the copy, and it doesn't alert you a second time. Only applies to new copies.
- **Marker**: every new copy gets one extra last line in its description, `CopyCal<hash> d<hash> s<id>` (a hash of the source's event id, which stays the same when the original is moved; a fingerprint of its description; and since 0.34 the source's own event id, without the calendar id). Calendar search finds the copy by that word at any date. Google cuts very long descriptions at the end, so CopyCal cuts a description above 5,000 characters itself (ending in "…") to keep the marker as the last line.
- **Moved or resized originals**: an event with no copy at its title + time is first looked up by its marker. A copy found elsewhere is reported (🔀, or ⚠️ when there are several) and no second copy is made. With *Update changed events* on (default), CopyCal opens that copy's editor and sets the original's date, times and title; with several copies it never changes anything. If the copy's fingerprint shows the description changed as well, the copy is replaced instead (see below). Calendar search lags behind fresh events, so same-title copies in view are also checked by opening them. Copies made before 0.28 have no marker and are not found.
- **Changed descriptions** (option *Look for changed descriptions*: every 7 days (default), always, or off): the marker line also holds a fingerprint of the original's description (`copycal<hash> d<hash>`). CopyCal opens the already-copied originals and compares (📝). *Every 7 days* is tracked per day: a day is checked when that was last done over 7 days ago (only real runs that finish a period count); *always* forces it, e.g. for testing. The copy's fingerprint comes from a local index (`chrome.storage.local`, this browser only: marker, fingerprint, copy id, check dates, no event content), so only the original is opened; without an index entry the copy's own marker line is read. With *Update changed events* on, that copy is **replaced**: a new copy via "Copy to" (formatted description included), and only once it shows up the old copy is deleted (to Calendar's trash). Notes typed into the old copy are lost; the copy mirrors the original. Slow: two popups per event. A copy without a fingerprint (made before 0.30) or without a source id (before 0.34) counts as changed and is replaced too, so old copies catch up once; with updating off they are only counted.
- Follow-up dialogs ("Save without video conference?", "Don't send") are confirmed automatically.
- **Originals gone from view** (0.34): a copy in view without its original in view is looked up by the source id (from the local index, which also learns it from originals in view, or from the copy's marker line). Calendar's editor URL opens the original by id from anywhere without a reload; CopyCal only reads its date there, then opens the original's popup in its day view. Found: the copy is updated (or replaced) right away, also outside the run's periods. Calendar says it can't open it: the copy's title gets `(verwijderd) ` in front; copies are never deleted for this. Copies made before 0.34 have no source id: the description check (see below) replaces them once, like copies without a fingerprint. Destination events without a marker are remembered locally and not opened again. A declined original hidden from view is reported only.

## Known limits

- Depends on Calendar's DOM and labels; a Google UI change can break it.
- Recreated items are plain events: no real out-of-office, focus time or working location in the destination.
- The English editor field names (`Title`, `Start date`, …) are assumed, only the Dutch ones are verified.
