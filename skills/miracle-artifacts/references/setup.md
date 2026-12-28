# Setting up

In an errand that Miracle started, all of this is done already: the address, a token that lasts as long as the errand, and the skills. The rest is for a Hermes of the owner's own.

Read this when `miracle.py doctor` complains, or Hermes has never talked to this hub.

## Address and token

The tool reads two environment variables:

| Name | What | Default |
|---|---|---|
| `MIRACLE_URL` | The hub | `http://127.0.0.1:7440`, right when Hermes runs on the hub's own machine |
| `MIRACLE_TOKEN` | An agent token | the one in `~/.config/miracle/token`, on the hub's machine |

On the hub's own machine the owner runs this once, in Miracle's folder:

```
npm run agent-login
```

It makes a lasting agent token, keeps it in `~/.config/miracle/token` (readable by the owner's account only) and never prints it. The tool reads that file when `MIRACLE_TOKEN` is not set. It lasts until it is revoked in Settings.

For a hub on another machine, or for the hub's MCP tools below, the owner makes a token in Miracle, under Settings, agent tokens. It goes in `~/.hermes/.env`, never in a page, a note or a command line:

```
MIRACLE_TOKEN=mir_...
```

Hermes passes `MIRACLE_TOKEN` to the terminal because this skill declares it. For a hub on another machine set `MIRACLE_URL` to its tailnet address, and let it through as well:

```yaml
# ~/.hermes/config.yaml
terminal:
  env_passthrough: [MIRACLE_URL]
```

Use the tailnet address, not a public one behind a sign-in page: the tool refuses to follow a redirect, so the token cannot be sent somewhere else.

## The hub's tools through MCP

Optional. It gives Hermes the hub's own tools as well: notes, the library, projects, cards.

```yaml
# ~/.hermes/config.yaml
mcp_servers:
  miracle:
    url: "http://127.0.0.1:7440/mcp"
    headers:
      Authorization: "Bearer ${MIRACLE_TOKEN}"
```

A tool named `artifact.list` appears as `mcp__miracle__artifact_list`.

## Where the skills come from

They live in the Miracle repository under `skills/`. Pointing Hermes at that folder keeps them current with the hub:

```yaml
# ~/.hermes/config.yaml
skills:
  external_dirs:
    - ~/workspace/miracle/skills
```

Hermes may edit skills in a folder it can write to. If an improvement is worth keeping, propose it to the owner; do not leave uncommitted changes in the repository.

To load all three with one command:

```
hermes bundles create miracle-page --skill miracle-artifacts --skill miracle-artifact-design --skill miracle-dataviz
```

Then `/miracle-page make me a ...`.

## A browser for the check

Any Chromium-family browser: `chromium`, Chrome, Edge or Brave. Set `MIRACLE_BROWSER` to its path when it is somewhere unusual. It runs headless with no network and a throwaway profile. Without one, `check` still reads the source but says `NOT LOOKED AT`.

## What the messages mean

| Message | Do |
|---|---|
| `No answer from the hub` | The hub is down or the address is wrong. On its machine: `systemctl --user status miracle` |
| `401: The Sigil does not know you` | The token is wrong or was revoked. Ask the owner for a new one |
| `403` | That step is the owner's. Ask; do not look for another way in |
| `redirects to ...` | `MIRACLE_URL` points at a public address with a sign-in page |
| `This hub is older than artifact.share` | The hub needs its next deploy. Until then ask the owner to press Share |
