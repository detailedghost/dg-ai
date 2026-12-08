# Clockout calendar

Needs the browser extension and a signed-in Outlook calendar. Without them, skip this source and ask the user for the week's meetings in one line.

## Step 1: WebMCP tool

```bash
dg pw --ext tools
```

If the list has `dg_outlook_calendar_list`:

1. Read its input schema from the list.
2. Build `start` and `end` from the `dg clockout inspect` output for the selected week: `week.weekStart` at 00:00 through `week.weekEnd` at 23:59, in its `timeZone`.
3. Pass an explicit `limit`. Pass `calendar` only when the schema has it.
4. Call it once for Monday through Friday:

```bash
dg pw --ext call dg_outlook_calendar_list '<json-args that match the schema>'
```

5. If the result count equals the `limit`, call again with a higher limit, or warn the user that events may be missing.

Each call asks the user for approval in the browser. Do not retry a denied call.

## Step 2: Work-week view fallback

Use this when the tool is not listed. Tell the user that the fallback runs. It uses the same method as `/dg:standup` and the same privacy rules.

1. Get the host: `dg config get plugins.clockout.settings.outlook_host`. If empty, run `dg config get plugins.standup.settings.outlook_host`. If both are empty, ask the user once for the host and offer to save it with `dg config set plugins.clockout.settings.outlook_host <host>`.
2. Open `https://<host>/calendar/view/workweek` with `dg pw --ext open <url>`. Go to the planned week with the calendar's date picker.
3. A redirect can stop on an error page, or land on a proxy host. Both are normal. Read from the host the browser reached. Do not save a proxy host.
4. Take one `dg pw --ext snapshot`. Click each "+N more" button to expand a crowded day.
5. Read the event labels:

```bash
dg pw --ext eval "[...document.querySelectorAll('button[aria-label],[role=button][aria-label]')].map(e=>e.getAttribute('aria-label')).filter(l=>/\d{1,2}:\d{2}|all day/i.test(l))"
```

## Keep and drop

- Keep each event's subject, start, end, all-day flag and your own response.
- Drop organizer, attendees, location and the account name.
- In the fallback, keep the time range from each label. Cut the rest after it.
- Skip all-day events marked Free, and work-location markers such as "Office" or "Remote".
- Never output attendee names, organizer names or the account name.
