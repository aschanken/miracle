# Installing Miracle

Miracle runs on a computer of yours and you use it in a browser. There are three ways to install it:

| You have | Use |
|---|---|
| Linux or macOS | [the installer](#1-linux-and-macos-the-installer) |
| Windows, or a server where you prefer containers | [Docker](#2-docker-windows-and-servers) |
| A wish to change the code | [the source](#3-from-source) |

Then: [first run](#first-run), [other devices](#reaching-it-from-other-devices), [updating](#updating), [backups](#backups), [uninstalling](#uninstalling).

## 1. Linux and macOS: the installer

You need [Node](https://nodejs.org) 22.13 or newer (it comes with npm). On macOS, `brew install node` works too. Install `git` as well, and on Linux `bubblewrap`, which keeps coding agents inside their own folder.

```bash
curl -fsSL https://raw.githubusercontent.com/aschanken/miracle/main/scripts/install.sh | sh
```

It never uses `sudo` and never installs Node. It:

1. downloads the newest release and checks it against its checksum;
2. puts it in `~/.local/share/miracle-app/` (macOS: `~/Library/Application Support/Miracle-app/`);
3. adds the `miracle` command in `~/.local/bin`;
4. runs Miracle in the background (a systemd user service on Linux, a LaunchAgent on macOS);
5. prints the address and your setup code.

To install without running it in the background, end the line with `| sh -s -- --no-service`, then run `miracle start` when you want it.

On Linux, run this once so Miracle keeps running after you log out and starts when the computer does:

```bash
sudo loginctl enable-linger "$USER"
```

On macOS, Miracle starts when you log in.

If anything is wrong, `miracle doctor` says what and how to fix it. `miracle help` lists the other commands.

## 2. Docker: Windows and servers

You need Docker (on Windows and macOS, Docker Desktop) and git.

```bash
git clone https://github.com/aschanken/miracle
cd miracle
docker compose up -d --build
docker compose exec miracle miracle setup-code
```

Then open http://127.0.0.1:7440. Miracle's data is in a Docker volume named for this folder (`miracle_miracle-data`).

Two things work differently in Docker:

- **Model servers on the same computer** are at `host.docker.internal`, not `127.0.0.1`. For Ollama the address is `http://host.docker.internal:11434/v1`. On Linux, Ollama only listens to its own computer unless you set `OLLAMA_HOST=0.0.0.0` for it, which also opens it to your network unless a firewall stops that.
- **Errands (work by coding agents) are weaker.** A coding agent has to be installed inside the image to run at all: add it to the `Dockerfile` and sign it in inside the container. It only sees folders you mount (see the commented line in `compose.yaml`), and there is no separate sandbox around each errand, so it can reach whatever the container can, including Miracle's data. For errands, use the Linux or macOS install.

## 3. From source

```bash
git clone https://github.com/aschanken/miracle
cd miracle
npm ci
npm run build
npm start
```

`node bin/miracle.mjs service install` runs this checkout in the background. [DEPLOY.md](DEPLOY.md) has the details of the service.

## First run

1. Open http://127.0.0.1:7440 on the computer Miracle runs on.
2. Enter the **setup code** and make your account. The code is printed when Miracle starts, and `miracle setup-code` shows it again. It exists so that nobody else can claim a new Miracle before you. A restart before you have an account makes a new code.
3. **Add a model source** under Settings, Model sources. Miracle needs a model to think with. Two examples:
   - **On your own computer, with [Ollama](https://ollama.com):** install it, run `ollama pull qwen3:14b` (or a model that suits your machine), then add a source with the address `http://127.0.0.1:11434/v1`. No key.
   - **Online, with [OpenRouter](https://openrouter.ai):** make a key there, then add a source with the address `https://openrouter.ai/api/v1` and your key. This costs money, and what you send goes to that service.

LM Studio, llama.cpp, vLLM, OpenAI and other servers that speak the OpenAI interface work the same way.

## Reaching it from other devices

At first Miracle answers only on the computer it runs on. Keep it that way unless you choose one of these. **Never put it on the open internet as it is.**

- **Tailscale (recommended).** Only your own devices can reach it, with HTTPS. Install [Tailscale](https://tailscale.com) on this computer and on your phone or laptop, then run `tailscale serve --bg 7440`. [DEPLOY.md](DEPLOY.md) shows how to give Miracle an address of its own.
- **A reverse proxy with HTTPS**, such as [Caddy](https://caddyserver.com). Point a name you own at the computer and use:

  ```
  miracle.example.com {
      reverse_proxy 127.0.0.1:7440 {
          flush_interval -1
      }
  }
  ```

  Make your account **before** you do this. Anyone who finds the name sees the sign-in page, so use a long password, and prefer to limit who can reach it (a VPN or an allow list).

## Updating

| Installed with | Run |
|---|---|
| the installer | `miracle update` (or run the installer again) |
| Docker | `git pull && docker compose up -d --build` |
| source | `git pull && npm ci && npm run build`, then restart |

`miracle update --version v1.2.3` picks a release. The one you had is kept: `miracle rollback` returns to it. Updating does not touch your data, but a newer Miracle may change the database when it starts, so make a backup first.

## Backups

Your data is one folder: `~/.local/share/miracle` on Linux, `~/Library/Application Support/Miracle` on macOS (`miracle status` shows it). 

- Miracle backs it up every night into `backups/` inside that folder. Set **Backup mirror folder** in Settings to keep a copy on another disk as well.
- `miracle backup ~/somewhere` writes one file now, while Miracle keeps running. It holds your data folder, including your keys, so keep it private. It does not hold the code folders of your projects, or their `.project` notes; the nightly backup does hold those notes.
- To restore, stop Miracle and unpack into an empty folder: `node scripts/restore.mjs <file> <empty folder>` (in the installed app, `~/.local/share/miracle-app/current/scripts/restore.mjs`). Then move that folder to where your data was.

In Docker: `docker compose exec miracle miracle backup /tmp/b.tar.gz`, then `docker compose cp miracle:/tmp/b.tar.gz .`

## Uninstalling

Installed with the installer:

```bash
miracle service remove
rm ~/.local/bin/miracle
rm -rf ~/.local/share/miracle-app          # macOS: ~/Library/"Application Support"/Miracle-app
```

Your data stays. Delete the data folder above too if you want it gone for good.

With Docker: `docker compose down` keeps your data, `docker compose down -v` deletes it.
