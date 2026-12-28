# Miracle

A self-hosted personal hub: notes that become agent work, projects with plans and errands, a library with a librarian, artifacts, and a home screen that shows only what needs you. Thin core, every feature a plugin, local inference first. Reachable only over your tailnet.

**Install** on Linux or macOS (needs Node 22.13 or newer):

```bash
curl -fsSL https://raw.githubusercontent.com/aschanken/miracle/main/scripts/install.sh | sh
```

On Windows, use Docker. [docs/INSTALL.md](docs/INSTALL.md) covers every way to install it, the first run, updating, backups and reaching it from your phone.

From a source checkout:

```
npm install
npm run build     # the web app
npm start         # the hub on http://127.0.0.1:7440; the first visit creates the owner, with the setup code the hub prints
npm run seed      # optional (against a MIRACLE_DEV=1 hub): a few notes, petitions and artifacts to look at
npm test
```

`npm run dev` runs the hub (with `MIRACLE_DEV=1`, where every request is the owner; never use on a reachable interface) and Vite together with hot reload on :7441. If the web app is opened with no hub behind it, it runs a pretend hub in the tab so the interface can still be explored; a flag in the corner says so.

- `docs/API.md` is the contract between the server modules and the web app. `shared/types.ts` holds the shapes.
- `AGENTS.md` holds the rules for anyone, person or agent, writing code here.
- `docs/INSTALL.md` covers installing; `docs/DEPLOY.md` covers the systemd unit, `tailscale serve` and backups.
- `.project/` is Miracle's own plan, kept in the protocol it implements. `skills/miracle-protocol/` teaches that protocol to any coding agent.

| Part | Is |
|---|---|
| Sigil | who is asking: Tailscale identity is you, agents carry tokens |
| Scroll | the one append-only event log: bus, audit trail and replay |
| Host | plugins as MCP servers, and the Hub MCP for agents |
| Choir | the models: any OpenAI-compatible server (Ollama, LM Studio, llama.cpp, OpenRouter…) or a Seraph engine, in three lanes |
| Ophanim | errands, each with a Scryer that guards and checks the worker |
| Voice, Seniors | the hub coordinator and one per project; they have no hands |
| Altar | petitions and reviews first, then the Watchtowers |
| Orison, Labors, Scriptorium, Epiphany | notes, projects, library, artifacts |

Runs natively on Linux and macOS (Linux is the better tested), and on Windows through Docker.
