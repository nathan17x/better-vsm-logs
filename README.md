# VSM Log Stream

Live, summarized view of Lawo VSM logs. It tails the active `*.log` file and groups the dozens to hundreds of interleaved lines each action produces into one colour-coded event: route, storage group recall, tally, GPI, format change, connection problem and so on. Click an event to see exactly the lines that belong to it.

```
 VSM server (Windows)            collector (this app)
 ┌────────────────────┐  SMB  ┌─────────────────────────────────────────────┐
 │ …\logs\xxxx.log    │──────▶│ tailer ─▶ parser ─▶ grouper ─▶ SSE ─▶ browser │
 │ (nothing installed)│ read  │ open→read→close every 1 s                    │
 └────────────────────┘ only  └─────────────────────────────────────────────┘
```

## Run the demo

You need two terminals.

```bash
pnpm install
```

```bash
pnpm demo --start 13:40
```

```bash
pnpm dev
```

Then open http://localhost:3000.

`pnpm demo` replays the sample log (the `*.log` in the project root) into `./demo-logs`, paced by the log's own timestamps. Control it from the **DEMO** bar in the app, or from its terminal:

- `space`: play/pause
- `←` / `→`: back/forward 1 minute
- `↓` / `↑`: back/forward 10 minutes
- `+` / `-`: speed

The bar's slider has a per-minute activity histogram, so you can jump straight to busy periods.

A skip or seek acts like a real VSM log rotation. The current file is closed, moved to `demo-logs/archive/` and gzipped, and a new `… HH-MM.log` starts at the new time. The streamer also writes `.configSync.log` and `.secondary.log` files next to it, so you can see the tailer ignore them.

Other options: `--speed 10`, `--paused`, `--port 4100`, `--source <file>`, `--out <dir>`.

## Run it for real

One container, started with Docker and brought back after a crash or reboot (`restart: unless-stopped`):

```bash
docker compose up -d --build
```

Open http://localhost:3000/config and fill in the primary and secondary servers:

| Field | Example | Notes |
| --- | --- | --- |
| Address | `10.0.0.10` | IP or host name. |
| Log folder | `Logs` or `D$\VSM\Logs` | Share name, then subfolders. You can also paste a whole `\\server\share\folder` path. `D$`-style admin shares need an administrator account, so a dedicated share is better. |
| Username | `DOMAIN\vsmreader` | Use an account that can only read that one folder. |
| Password | | Stored unencrypted in the container's `config` volume, readable only by the app. Never sent back to the browser. |

**Test connection** signs in once and shows the active log and its last entry. **Save** applies right away, without a restart. Both servers are followed at the same time; switch between them at the top of the main page. There's no automatic failover.

The app has no login. Anyone who can reach port 3000 can read the logs and change these settings, so keep it on a trusted network. Changing a server's address or username means entering its password again, so a saved password can't be redirected to another machine.

### What this does to the VSM servers

- Nothing is installed on them.
- Each server gets one SMB session, kept open. Every `VSM_POLL_MS` (1 s) the active log is opened, its new bytes are read, and it's closed. Every `VSM_LIST_MS` (5 s) the folder is listed for a newer log.
- Files are opened read-only with full sharing, so VSM can still write, rename and delete them. This was tested against Samba, not Windows: check a rotation on the secondary server first.
- After an error, retries back off to one every 30 s. A refused login isn't retried until you save the settings again, so it can't lock the account.
- After a long gap, the app skips to the end of the log instead of pulling more than 16 MB.

The active log is the newest file matching `VSM_LOG_INCLUDE` and not `VSM_LOG_EXCLUDE` (`configSync` and `secondary` logs by default). See `.env.example` for all settings.

### Add the demo

This adds a "Demo" source that replays the sample log. The log is mounted from the project folder, never copied into the image.

```bash
docker compose -f compose.yaml -f compose.demo.yaml up -d --build
```

## Development

To reach SMB servers from `pnpm dev`, install the reader's one dependency:

```bash
python3 -m venv .venv && .venv/bin/pip install -r smb/requirements.txt
```

`pnpm dev` keeps its settings in `data/config.json`.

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
| `src/lib/vsm/hub.ts` | One hub per source; pushes updates to browsers |
| `src/app/api/config` | Read, save and test server settings |
| `src/app/api/stream` | SSE stream: a snapshot, then updates |
| `src/app/api/events/[id]` | Raw lines for one event |
| `src/app/api/demo/*` | Proxy to the demo streamer |
| `src/components/vsm/*` | Dashboard UI |

## Not done yet

- **Persistence.** Events are held in memory only (about the last 4000). PocketBase is the natural next step for history and search across restarts.
