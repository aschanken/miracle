---
name: miracle-protocol
description: Work autonomously in any repository using a `.project/` directory without a hub server. Use when a repo contains `.project/project.yaml` and `.project/plan/`.
---

# Miracle `.project/` Protocol (Standalone Agent Workflow)

The `.project/` directory is the source of truth for a project. You need no running hub server—only plain files and git.

**Working on an errand from a Miracle hub** (your prompt opens with assigned ports and "Where you work")? Then the hub already claimed the step, made your worktree and keeps `.project/errands/<id>/`. Follow the errand's own instructions, skip steps 2 to 4, 6 and 7 below, and do not write or commit a handoff file.

## Layout

- `.project/project.yaml` — project id, name, goals, `dispensation` (`ask_first` | `act_then_tell` | `vigil`).
- `.project/BRIEF.md` — intent, goals, constraints, and non-goals. Read this first.
- `.project/specs/<feature>.md` — numbered requirements written `- **S-1** The thing must …`.
- `.project/plan/<id>.md` — one file per plan node (e.g. `3.2.1.md`), YAML frontmatter + `# Title` + body.
- `.project/remembrance/<subject>.md` — durable answers and local conventions for future agents.
- `.project/decisions.md` — answered user decisions (`## <ts>`, `**Q:**`, `**A:**`).
- `.project/LEDGER.md` — append-only log of approved, finished leaves.
- `.project/errands/<id>/` — `brief.md`, `handoff.md`, `summary.md`, `seal.json`.
- `.project/SCRATCH.md` — informal notes.

## Core Rules

1. **Never mark a node `done` yourself.** When your work passes `done_when`, set `status: review_ready`. Only the user marks a node `done` and appends `LEDGER.md`.
2. **Never perform an undoable step without the user (OYAU).** Pushing to a remote, merging to `main`, deploying, deleting external state, or spending money requires explicit user approval. Stop, explain the options, and ask.
3. **Preserve unknown frontmatter keys and untouched body text** when editing any `.project/plan/<id>.md` file.
4. **One file per node.** Edit only the node you claimed so parallel worktrees do not collide.

## Step-by-Step Loop

### 1. Orient
Read these files before touching code:
- `.project/BRIEF.md` and `.project/project.yaml`
- Every file in `.project/remembrance/` and `.project/decisions.md`
- Any `.project/specs/<feature>.md` cited by your target node's `specs:` list

### 2. Find a Ready Leaf
Scan `.project/plan/*.md`. A node is a **ready leaf** when ALL of the following hold:
- No other plan node lists `parent: "<this id>"` (it is a leaf).
- Frontmatter `status` is `todo` or `ready`.
- Frontmatter `lane` is `agent` (skip `you` and `research` unless specifically instructed).
- Frontmatter `after` is absent, or the referenced node's effective status is `done` (for a parent, all its children are `done`).

Read the node AND every ancestor up to the root (`parent` chain) so you understand the larger outcome.

### 3. Claim the Node
Before writing code, edit `.project/plan/<id>.md`:
- Change `status: todo` (or `ready`) to `status: working`.
- Optionally record `worker: <your agent name>` and `errand: <errand-id>` (e.g. `err_<node-slug>` or an existing errand id).
- If the file is already `working`, `blocked`, `review_ready`, or `done`, do not take it—pick another ready leaf.

### 4. Work in an Isolated Worktree
Create a branch and git worktree from the repo's default branch so you never dirty the main working tree:
```bash
git worktree add ../wt-<node-id> -b task/<node-id>
```
Do all implementation and testing inside that worktree. Keep diffs focused on the node's `outcome` and cited `specs`.

### 5. Verify with `done_when`
Run the exact command in the node's `done_when` frontmatter field inside your worktree.
- If it fails, fix the issue and re-run until it passes cleanly.
- If you are genuinely blocked by missing credentials, contradictory requirements, or an undoable choice, set `status: blocked`, document the blocker clearly in `handoff.md`, and stop.

### 6. Write Handoff and Remembrance
Create `.project/errands/<errand-id>/handoff.md` (use the node's `errand` id, or `local-<node-id>` if none was assigned):
- Answer the node's `outcome`, body requirements, and every cited spec line (`<spec>#<must>`) **line by line** with concrete file paths and test evidence.
- Include the exact `done_when` command and its verbatim pass/fail result.
- Note any risks, follow-ups, or unverified surfaces honestly.

If you learned anything non-obvious (build quirk, environment detail, user preference, schema invariant) that a future agent would otherwise ask the user again, record it concisely in `.project/remembrance/<subject>.md`.

### 7. Mark `review_ready` and Commit
1. Update `.project/plan/<id>.md` frontmatter: set `status: review_ready` (and `errand: <errand-id>` if you created one). Do **not** set `status: done`.
2. Stage only your owned paths and commit with the required trailer:
```bash
git commit -m "<type>: <short summary>" -m "Task: <node-id>" -- <paths>
```
3. Leave the branch unmerged and unpushed unless the user explicitly instructed otherwise. Report the worktree path, branch name, handoff path, and verification output.
