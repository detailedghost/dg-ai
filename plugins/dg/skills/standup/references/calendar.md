# Standup calendar

Needs the browser extension and a signed-in Outlook calendar. Without them, skip this source and ask the user for the meetings.

## Step 1: WebMCP tools

```bash
dg pw --ext tools
```

If the list has calendar tools (for example `dg_outlook_calendar_list`), read the tool's input schema from the list and call it for each day you need:

```bash
dg pw --ext call dg_outlook_calendar_list '<json-args that match the schema>'
```

Use the result as in "Reading events". Each call asks the user for approval in the browser. Do not retry a denied call.

## Step 2: Work-week view fallback

Use this when no calendar tool exists.

1. Get the host: `dg config get plugins.standup.settings.outlook_host`. If it is empty, ask the user.
2. Open `https://<host>/calendar/view/workweek` with `dg pw --ext open <url>`.
3. Redirects can fail. A redirect from `outlook.office.com` may stop on an error page. Single sign-on may also land on a proxy host that ends in `.mcas.ms`. Both are normal. Stay on the host that the browser reached and read from there. Do not copy the proxy host into config.
4. The work-week view shows one week. Collect events for both `date` and `previous`. On a Monday, `previous` is in the week before. A `--date` can fall outside the current week too. Go to each week (use the calendar's date picker or its previous and next week buttons), and read each one in turn.
5. In each week, take one `dg pw --ext snapshot`. Click each "+N more" button to expand a crowded day. Snapshot again if the refs go stale.
6. Read the event labels:
   ```bash
   dg pw --ext eval "[...document.querySelectorAll('button[aria-label],[role=button][aria-label]')].map(e=>e.getAttribute('aria-label')).filter(l=>/\d{1,2}:\d{2}\s?[AP]M|all day/i.test(l))"
   ```

## Reading events

- Keep the title only. The label also has the time, the place and the organizer. Cut at the time range. Drop the rest.
- Skip all-day events marked Free. Skip work-location markers such as "Office" or "Remote".
- Yesterday: one line, `Meetings: A, B, C`. If there were none, leave the line out.
- Today: list meetings with their start times. If there are none, write `No meetings, focus day`.
- Never output attendee names, organizer names or the account name.
