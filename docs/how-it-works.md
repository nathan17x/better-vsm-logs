# How it works

## What this does to the VSM servers

- Nothing is installed on them.
- Each server gets one SMB session, kept open. Every `VSM_POLL_MS` (1 s) the active log is opened, its new bytes are read, and it's closed. Every `VSM_LIST_MS` (5 s) the folder is listed for a newer log.
- Files are opened read-only with full sharing, so VSM can still write, rename and delete them. This was tested against Samba, not Windows: check a rotation on the secondary server first.
- After an error, retries back off to one every 30 s. A refused login isn't retried until you save the settings again, so it can't lock the account.
- After a long gap, the app skips to the end of the log instead of pulling more than 16 MB.

- Old logs are read only when someone opens one, or drags the timeline: the whole file, 1 MB at a time with a short rest in between. See [Old logs](#old-logs).

The active log is the newest file matching `VSM_LOG_INCLUDE` and not `VSM_LOG_EXCLUDE` (`configSync` and `secondary` logs by default). See `.env.example` for all settings.

## How events are grouped (`src/lib/vsm/grouper.ts`)

VSM logs record their own cause-and-effect, which is what separates simultaneous events reliably:

1. **Cause links.** Most entries name the entry that caused them: `@… A#01360168-0000 [Et…] A#01360167-0000 {PanelContext…}`. Following these links connects button press → panel context → each `StoredSignal` connect → network-layer jobs.
2. **Step references.** Later device-update lines refer back to an event's numbered steps (`A#01360168-0003`).
3. **Signal names.** Entries without links (echoes from the peer servers, Ember+ consumer acks, vLayer notifications) are matched by the signals they mention (`"MON 403B"`, `<C100_A-GW29-vRx_09>`, `{vCAM 16}`) against events that are still open.
4. **Delayed confirmations.** `Success:` / `Failure:` lines arrive about 3 s later but carry the original action time, so they're matched to the event whose actions cover that time. Failures turn the event red.
5. **Short time windows.**
   - Tally and GPI input changes within 40 ms are treated as one switcher transition.
   - Repetitive noise (GPO-state warnings, reconnect loops, peer sync) goes into short-lived "ambient" buckets per category.
   - Entries that nothing claims go into buckets by type: Peer sync (`Server … (SN …)` echoes), Network layer, vLayer, Ember+ and Unclassified. These, and Device writes, are hidden by default.
6. **External triggers.** ProBel SW-P-08 commands (`[from …-Client [pro-bel …]]`) become ProBel route events, and `jump to … page … triggered by {GP-I/O …}` becomes a Page jump event.

The ⑂ icon on a row means its lines were interleaved in the file with another event happening at the same time, and were separated.

To check the grouping against a whole log without the UI:

```bash
pnpm analyze "<file>.log" 13:41 30
```

```bash
pnpm tsx scripts/inspect.ts "<file>.log" 13:41:58 storageGroup
```

## When the log rotates

Within `VSM_LIST_MS` of a newer file appearing, the app reads what is left of the old one and moves on to the new one. Events from the old file stay in the list. The server keeps the last 4000 events in memory, and a page that is opened or reloaded starts with the last 600.

## Old logs

`src/lib/vsm/history.ts` reads one file from start to end through the same parser and grouper as the live log, and answers searches and time jumps from memory.

- It lists the log folder and the folders directly inside it (up to 20), and opens `.log`, `.log.gz` and `.zip` files. The names must pass `VSM_LOG_INCLUDE` and `VSM_LOG_EXCLUDE`.
- The last two opened logs per server stay in memory until nobody has looked at them for 10 minutes.
- Of a log over `VSM_HISTORY_MAX_BYTES` (200 MB), only the end is opened, and the page says so. A compressed log over that size is refused.
- The current log can be opened this way too. That is what the timeline above the live list does.

## Format changes

A source format change is an error if VSM calls it critical or flapping. A flapping change that belongs to another event, such as a route, marks that event as an error.

## Reporting unclassified lines

**Export unclassified** downloads a text file with every entry in the Unclassified buckets of the server being shown, sorted by header pattern. Raw lines are included in full, so the file is enough to write new rules from. It covers the events still in memory (about the last 4000 of all types), whatever filters are set in the browser. While an old log is open, it covers that whole log instead.

The lines contain signal names and IP addresses from your system, so check the file before posting it publicly.

## Demo replayer

`pnpm demo` replays the sample log (the `*.log` in the project root) into `./demo-logs`, paced by the log's own timestamps. Control it from the **DEMO** bar in the app, or from its terminal:

- `space`: play/pause
- `←` / `→`: back/forward 1 minute
- `↓` / `↑`: back/forward 10 minutes
- `+` / `-`: speed

The bar's slider has a per-minute activity histogram, so you can jump straight to busy periods.

A skip or seek acts like a real VSM log rotation. The current file is closed, moved to `demo-logs/archive/` and gzipped, and a new `… HH-MM.log` starts at the new time. The streamer also writes `.configSync.log` and `.secondary.log` files next to it, so you can see the tailer ignore them.

Other options: `--speed 10`, `--paused`, `--port 4100`, `--source <file>`, `--out <dir>`.

## Layout

| Path | What it does |
| --- | --- |
| `docker/start.mjs` | Container entrypoint: runs the web app, plus the replayer in demo mode |
| `demo/streamer.mjs` | Demo replayer with an HTTP control API (no dependencies) |
| `smb/reader.py` | Read-only SMB access, one process per server |
| `src/lib/vsm/source.ts` | Log folders: SMB or local |
| `src/lib/vsm/config.ts` | Server settings: validation and storage |
| `src/lib/vsm/tailer.ts` | Follows the active log, handles rotation and outages |
| `src/lib/vsm/parser.ts` | Turns lines into entries (header plus continuation lines) |
| `src/lib/vsm/grouper.ts` | Turns entries into events |
| `src/lib/vsm/summarize.ts` | Turns an event into a title, details and category |
| `src/lib/vsm/report.ts` | Builds the report of unclassified entries |
| `src/lib/vsm/history.ts` | Opens old logs on request |
| `src/lib/vsm/unpack.ts` | Reads `.gz` and `.zip` logs |
| `src/lib/vsm/hub.ts` | One hub per source; pushes updates to browsers |
| `src/app/api/config` | Read, save and test server settings |
| `src/app/api/stream` | SSE stream: a snapshot, then updates |
| `src/app/api/events/[id]` | Raw lines for one event |
| `src/app/api/history` | List old logs, and read events from one |
| `src/app/api/unclassified` | Download the report of unclassified entries |
| `src/app/api/demo/*` | Proxy to the demo streamer |
| `src/components/vsm/*` | Dashboard UI |

## Not done yet

- **Persistence.** Events are held in memory only (about the last 4000), and old logs are read again each time they are opened. Searching across several logs at once would need a database such as PocketBase.
