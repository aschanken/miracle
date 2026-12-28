# Deploying Miracle

Miracle binds `127.0.0.1:7440` and relies on Tailscale Serve for TLS and identity (ROYT).

To just install Miracle, see [INSTALL.md](INSTALL.md). This page is the detail behind a systemd service on a tailnet, for a source checkout.

## 1. Install and build

```bash
cd ~/workspace/miracle
npm ci
npm run build
```

### Where the data lives

One folder holds the database, notes, artifacts and keys. Miracle picks it at start and logs it:

1. `MIRACLE_DATA`, if set.
2. `./data` in the folder it was started from, if `./data/miracle.db` exists there (or in dev mode).
3. Otherwise your own data folder: `~/.local/share/miracle` on Linux (`$XDG_DATA_HOME/miracle` if set), `~/Library/Application Support/Miracle` on macOS, `%APPDATA%\Miracle` on Windows.

The examples below say `data/`; read it as whichever folder your hub logs. Scripts such as `npm run agent-login` follow the same rule, so set `MIRACLE_DATA` for them if you set it for the service.

## 2. Systemd user service

`node bin/miracle.mjs service install` (or `miracle service install`) writes a unit for the folder it is in, with the full path to Node and your `PATH`, and starts it. It will not overwrite a unit it did not write unless you add `--force`. Your own settings go in `systemctl --user edit miracle`.

To do it by hand instead:

```bash
mkdir -p ~/.config/systemd/user
cp scripts/miracle.service ~/.config/systemd/user/miracle.service
systemctl --user daemon-reload
systemctl --user enable --now miracle.service
sudo loginctl enable-linger "$USER"
```

Logs: `journalctl --user -u miracle.service -f` (adjust `WorkingDirectory` in the unit if needed). Dev mode is opt-in (`MIRACLE_DEV=1` only) and must never be set in the unit.

## 3. Its own address on the tailnet

Miracle gets a tailnet device of its own, the same way Talent does: a Tailscale container on host networking that serves the hub on 443 and 80.

```bash
bash scripts/linux/tailnet-device.sh     # first run prints a sign-in link; open it, then run it again
```

It answers at `https://miracle.<tailnet>.ts.net`, tailnet only, never Funnel. The first visit asks you to create the owner account. It needs the one-time setup code, which Miracle prints at start (`journalctl --user -u miracle.service`) and keeps in the file `setup-code` in its data folder until the owner exists. A restart before then makes a new code. After that people sign in with a username and password, and owners manage accounts under Host. Serve adds `Tailscale-User-Login`, but a program on this machine could send that header too, so it signs in only an account that linked the login and turned trust on. Agents carry tokens.

On Windows the same container runs under Docker Desktop with its serve proxies pointed at `http://192.168.65.254:7440` instead of `127.0.0.1`; that script is not written yet.

## 4. Backups

### SQLite via Litestream (`data/miracle.db`)

Save `/etc/litestream.yml` (or `~/.config/litestream.yml`) and run `litestream replicate`:

```yaml
dbs:
  - path: /home/you/workspace/miracle/data/miracle.db   # your checkout's data/miracle.db
    replicas:
      - type: s3
        bucket: my-miracle-backups
        path: miracle.db
        sync-interval: 60s
```

### Nightly git snapshot of notes (`data/notes`)

Initialize a repo once inside `data/notes/`, then add a nightly user cron entry (`crontab -e`):

```cron
15 3 * * * cd ~/workspace/miracle/data/notes && git add -A && git diff --cached --quiet || git commit -m "nightly notes $(date +\%F)"
```
