# Miracle: rules for anyone writing code here

Miracle is a self-hosted personal hub on one computer, reachable only over the tailnet. Thin core, every feature a module or plugin. Local inference first: every model is reached through the Choir (`server/choir`), which asks model sources: any OpenAI-compatible server, or a Seraph engine service. Read `docs/API.md` before writing anything; it is the contract between server modules and the web app.

## Stack
- Node 22.13+ run with `tsx`, TypeScript strict, ESM, imports carry the `.ts` extension.
- HTTP: Hono. Database: built-in `node:sqlite` through `server/core/db.ts` (`db`, `migrate`, `tx`). No ORM.
- Web: React 19 + Vite + zustand in `web/`. Hand-written CSS. Owned by the UI author; backend work never edits `web/`.
- No new npm dependencies without saying so in your handoff. Already installed: hono, yaml, zod, @modelcontextprotocol/sdk, @agentclientprotocol/sdk.

## Shape of a module
`server/<name>/index.ts` exports `register(core: Core)`. It runs its migrations (`core.migrate('<name>.001', sql)`), mounts routes on `core.app` under `/api/...`, registers tools with `core.tools.register`, and may put a service object on `core.services.<name>` for other modules. Never call another module at import time; look services up lazily inside handlers.

## Laws (the analavos)
- **TCEP** Thin core, everything a plugin. Do not grow `server/core/`.
- **LFCH** Local first, cloud hired. Default worker and model are local.
- **OYAU** Only you approve the undoable. A tool that cannot be undone is `gated: true`; `isOwner(c.get('actor'))` from `server/core/sigil.ts` is the only approval (`kind === 'you'` alone means any signed-in person, including a member or viewer). An agent saying the user agreed is not approval.
- **ROYT** Reachable only over your tailnet. Bind 127.0.0.1; `tailscale serve` fronts it.
- **PFMB** Protocol first. `.project/` files in a repo are the truth for projects; the database only indexes them.
- **SHNH** A Senior has no hands. Coordinators get no shell and no file edits.

## Conventions
- Every state change appends one line to the Scroll: `core.scroll.append({ type: 'noun.verb', actor, project, errand, summary, data })`. `summary` is one plain sentence a person can read in a feed. The web app updates from the Scroll stream, so an unlogged change is an invisible change.
- External text (web captures, public artifact submissions, webhooks) is `trust: 'external'`. It reaches a model quoted as data, never as instructions, and never resumes an agent that has tools without your approval.
- Errors: throw `ToolError(message, status)` from `server/core/tools.ts`; the app turns it into `{ error }`.
- Return exactly the shapes in `shared/types.ts`. If a shape is wrong for your module, say so in the handoff rather than changing it.
- Tests: `test/<module>.test.ts` with `node:test`, run by `npm test`. Use a temp `MIRACLE_DATA` dir. `npm run typecheck` must pass.
- Names: Sigil (auth), Shewstone (UI shell), Scroll (event log), Host (MCP host), Ophanim (runner), Choir (Miracle's models: sources, lanes, spend; "Models" in the plain look; a Seraph engine is one kind of source), Ark (secrets), Voice (hub coordinator), Senior (project coordinator), Errand (thread of work), Scryer (errand steward), Petition (decision card), Seal (receipt), Altar (home: decisions first), Orison (notes), Labors (projects; `server/ladder` keeps its old folder name, and "ladder" now only means the steps of one coding task), Goals (what a project is for, each a tree of tasks), Gitcare (every project's history, Keep, Undo, GitHub), Scriptorium + Lector (library + librarian), Epiphany (artifacts), Vigil (night shift), Watchtowers (status), Trumpet (push), Remembrance (memory), Dispensation (autonomy dial).


## Git
- Work on a branch of your own, never straight on `main`, one task per branch. Commit small steps with titles like `type: what changed`.
- Never commit secrets, `.env`, anything under `data/` or `plugins/local/`, or personal details such as home paths, machine names, addresses or emails. Read those from ignored config.
- Ask before anything that throws work away: `git reset --hard`, `git push --force`, `git clean`, `git restore .`.
- If `docs/WORKSHOP.md` exists, it is the owner's fuller git rules for this copy. Follow it; it wins over this section.
