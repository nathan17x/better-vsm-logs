# Better VSM Logs

Live, readable Lawo VSM logs in your browser. Each action (a route, storage group, tally, GPI and so on) becomes one colour-coded line, even when VSM wrote hundreds. Click it to see exactly the raw log lines behind it.

It reads the logs over a normal Windows file share, so nothing gets installed on the VSM servers.

![The event list, with GPI routes, format changes, a storage group and warnings](docs/screenshot.png)

## Quickstart

You need Docker, and a Windows share of the VSM log folder with a read-only account.

```bash
git clone https://github.com/nathan17x/better-vsm-logs.git
```

```bash
cd better-vsm-logs
```

```bash
docker compose up -d --build
```

Open http://localhost:5555/config, fill in your primary and secondary servers, press **Test connection**, then **Save**.

- **Address:** IP or host name, like `10.0.0.10`
- **Log folder:** the share name plus any subfolders, like `Logs\VSM`, or a whole `\\server\share\folder` path
- **Username:** like `DOMAIN\vsmreader`

## Before you use it in production

- The app has no login. Anyone who can reach port 5555 can read the logs and change the settings, so keep it on a trusted network.
- Passwords are stored unencrypted in the container's Docker volume.
- SMB access has been tested against Samba, not Windows yet. Try your secondary server first and watch it through a log rotation.

## Going back in time

Drag the timeline, or type a time, to go to that point in the current log. **Old logs** lists the earlier files in the folder, including `.zip` and `.gz` ones and those moved into a subfolder. The label filter and search box cover the whole file. **Back to live** returns to the live list.

## Lines it doesn't recognise

Log lines without a matching rule are labelled **Unclassified**. Press **Export unclassified** to download them all as a text file, ready to hand over for adding new rules.

## Try it with a saved log

Put a VSM `.log` file in this folder and pass its name. It's replayed at its original pace, and you can skip through it.

```bash
DEMO_LOG="my-log.log" docker compose -f compose.yaml -f compose.demo.yaml up -d --build
```

## Development

```bash
pnpm install
```

```bash
python3 -m venv .venv && .venv/bin/pip install -r smb/requirements.txt
```

```bash
pnpm dev
```

The development server is at http://localhost:3000. To replay a saved log while developing, run `pnpm demo` in a second terminal.

[How it works](docs/how-it-works.md) covers the load on the VSM servers, how events are grouped, and the code layout. Optional settings are in [.env.example](.env.example).

## License

[GPL-3.0](LICENSE)
