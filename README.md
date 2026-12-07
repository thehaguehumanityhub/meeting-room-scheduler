# Meeting room availability for humanityhub.org

A read-only test that shows which meeting rooms are free or booked, on the Book meeting rooms page. Nothing else: no booking, no payment, no names.

## How it works

1. Every 10 minutes, a GitHub Actions workflow in this repository fetches the bookings from OfficeRnD with read-only access.
2. It keeps only the room name, start time and end time, and publishes them to GitHub Pages as `availability.json`. Who booked, company names and meeting titles are never saved anywhere.
3. A Shortcoder snippet on the website loads `room-availability.js`, which reads that file and draws the calendar.

If anything goes wrong (OfficeRnD unreachable, data more than 3 hours old), the calendar hides itself and the rest of the page is unchanged.

Until the OfficeRnD credentials are added, the workflow publishes **sample data**, and the calendar says so in orange text. This lets you test the whole set-up first.

## What is in this repository

| File | What it does |
| --- | --- |
| `.github/workflows/update-availability.yml` | Runs every 10 minutes: fetches bookings and publishes them |
| `.github/workflows/keep-alive.yml` | Makes a small commit once a month, because GitHub switches off scheduled workflows in public repositories after 60 days without activity |
| `scripts/fetch-availability.mjs` | Talks to OfficeRnD and writes `availability.json` |
| `config/rooms.json` | Which rooms to show, in which order, with their capacity |
| `public/room-availability.js` and `.css` | The calendar shown on the website |
| `public/index.html` | A preview page, handy for checking without WordPress |
| `shortcoder-snippet.html` | The code to paste into Shortcoder |

## Part A: GitHub set-up (one time)

The code lives in [thehaguehumanityhub/meeting-room-scheduler](https://github.com/thehaguehumanityhub/meeting-room-scheduler).

1. **Switch on GitHub Pages.** Go to Settings > Pages. Under Build and deployment, set Source to **GitHub Actions**.
2. **Run it once.** Go to the Actions tab. If GitHub asks, enable workflows. Choose "Update room availability" on the left, then Run workflow.
3. **Check the preview.** Open https://thehaguehumanityhub.github.io/meeting-room-scheduler/. Without OfficeRnD credentials you see "Sample data for testing, not real bookings".

## Part B: show it on the test environment

4. In WordPress on the **test environment**, go to Shortcoder and create a new shortcode called `room_availability`.
5. Paste in the contents of `shortcoder-snippet.html` and save.
6. Edit the test copy of the Book meeting rooms page and add the shortcode `[sc name="room_availability"]` where the calendar should appear. Preview on a computer and on a phone.

Settings you can change in the snippet:

| Setting | Default | Meaning |
| --- | --- | --- |
| `data-open` | `08:00` | First hour shown |
| `data-close` | `18:00` | Last hour shown |
| `data-days` | `7` | How many days visitors can step through, up to 14 |
| `data-title` | Meeting room availability | Heading above the calendar |

Check the opening hours against the Hub's actual business hours.

## Part C: switch to real OfficeRnD data

7. **Ask the OfficeRnD admin** to create an application under Settings > Data & Extensibility > Developer Tools with only these two scopes: `flex.space.bookings.read` and `flex.space.resources.read`. Ask for the client ID and secret through a password manager.
8. **Add the credentials to GitHub.** In the repository go to Settings > Secrets and variables > Actions.
    - On the Secrets tab, add `OFFICERND_CLIENT_ID` and `OFFICERND_CLIENT_SECRET`.
    - On the Variables tab, add `OFFICERND_ORG_SLUG` with the organisation slug (probably `humanityhub`; the admin can confirm it), and `DEBUG_FIELDS` with the value `true` for the first test.
9. **Run the workflow again** (Actions > Update room availability > Run workflow) and open the log of the "Fetch availability from OfficeRnD" step. It should say:
    - `Mode: LIVE`
    - the number of meeting rooms found, with no "not found" warnings
    - the number of bookings received and written
    - with `DEBUG_FIELDS`, the field names (never the contents) of one room and one booking
10. **Compare** the calendar with the OfficeRnD calendar for today and tomorrow. If it matches, delete the `DEBUG_FIELDS` variable.

If a room shows "not found in OfficeRnD", its name in `config/rooms.json` does not match OfficeRnD. Edit the file on GitHub so the names match.

## Part D: go live

11. Once the test has been signed off, repeat Part B on the live site.

## Looking after it

- **Monthly check:** open the Actions tab and make sure the latest runs have green ticks. GitHub also emails the account that set up the schedule when runs fail.
- **Pause it:** remove the shortcode from the page. To stop fetching too, go to Actions, choose the workflow, and choose Disable workflow from the menu.
- **Change rooms or capacities:** edit `config/rooms.json` on GitHub. Remove a line to hide that room.
- **Timing:** GitHub does not run schedules exactly on time; delays of 10 to 30 minutes happen, especially around the start of the hour. The calendar shows when it was last updated.
- **When the free API period ends:** if OfficeRnD switches off API access, the runs fail, the data goes stale and the calendar hides itself after 3 hours.

## Troubleshooting

| What you see | Likely cause | What to do |
| --- | --- | --- |
| Calendar does not appear at all | Data missing or older than 3 hours | Open the browser console (right-click > Inspect > Console) and look for "Room availability hidden"; check the Actions tab |
| Run fails with "Token request failed" | Wrong client ID or secret, or missing scopes | Re-enter the secrets; ask the admin to check the scopes |
| Run fails with "HTTP 403" | The application lacks a scope | Ask the admin to add the scope |
| "Bookings were received but none could be read" | OfficeRnD uses different field names than expected | Run with `DEBUG_FIELDS` set to `true` and share the field names from the log |
| Still shows sample data | A secret or the `OFFICERND_ORG_SLUG` variable is missing, or `DEMO_MODE` is set to `true` | Check Settings > Secrets and variables |

## Privacy

The published file is public by design: it contains room names and busy times only. The fetch script keeps three fields per booking (room, start, end) and joins overlapping bookings, so the file does not even reveal how many separate bookings a room had. The OfficeRnD credentials are stored as encrypted GitHub secrets and are only read-only.
