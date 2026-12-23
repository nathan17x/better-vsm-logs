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

## Run with Docker

One container runs the web app and the demo replayer together. It starts with Docker and comes back after a crash or reboot (`restart: unless-stopped`).

```bash
docker compose up -d --build
```

Then open http://localhost:3000. Stop `pnpm dev` first, since both use port 3000.

- **Sample log:** it's mounted from the project folder, not copied into the image. To run this on another machine, copy the log there too.
- **After a restart:** the replay begins again at `DEMO_START`. `DEMO_SPEED` sets the starting speed.
- **Real logs:** in `compose.yaml`, set `DEMO: "0"`, remove the sample log mount and uncomment the `/logs` mount. The other `VSM_*` settings from `.env.example` can go under `environment`. Leave `VSM_LOG_DIR` alone; it's already `/logs`.
- **Access:** the app has no login. Anyone who can reach port 3000 can read the logs.

## Production

The app only needs to read the log folder. Mount the VSM log share **read-only** on the collector and set `VSM_LOG_DIR` (see `.env.example`):

```bash
sudo mount -t cifs //vsm1a/Logs /mnt/vsm-logs -o ro,username=vsmreader,cache=none,actimeo=1
```

What this means for the VSM box:

- Nothing is installed on it.
- The load is one small SMB read of the new bytes every `VSM_POLL_MS`.
- The file is opened and closed on every poll, so the collector never holds a handle that could stop VSM from renaming or zipping the log at rotation. Before relying on this, test a rotation while the collector is running.

How the tailer finds the file:

- **Active file:** the newest file matching `VSM_LOG_INCLUDE`, excluding `VSM_LOG_EXCLUDE` (by default the `configSync` and `secondary` logs).
- **Rotation:** when a newer file appears, the tailer finishes reading the old one, if it's still there, then switches.
- **Truncation or replacement:** detected from the file shrinking or its file ID changing.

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
| `src/lib/vsm/tailer.ts` | Polls the directory and file with open → read → close, handles rotation |
| `src/lib/vsm/parser.ts` | Turns lines into entries (header plus continuation lines) |
| `src/lib/vsm/grouper.ts` | Turns entries into events |
| `src/lib/vsm/summarize.ts` | Turns an event into a title, details and category |
| `src/lib/vsm/hub.ts` | One per server process; pushes updates to browsers |
| `src/app/api/stream` | SSE stream: a snapshot, then updates |
| `src/app/api/events/[id]` | Raw lines for one event |
| `src/app/api/demo/*` | Proxy to the demo streamer |
| `src/components/vsm/*` | Dashboard UI |

## Not done yet

- **Persistence.** Events are held in memory only (about the last 4000). PocketBase is the natural next step for history and search across restarts.
- **SMB client.** The tailer has a `FileSource` interface. Today it uses the local filesystem (that is, a CIFS mount); an SMB client library could replace it if mounting isn't allowed.
