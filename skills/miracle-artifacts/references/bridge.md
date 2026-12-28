# What a page can do: `window.hub`

Read this before using a `hub.` call. It is there before the page's own body scripts run. Every call returns a promise unless it says otherwise.

| Call | Needs capability | Works on an outside link |
|---|---|---|
| `hub.artifact` | none | yes |
| `hub.data.get(name)`, `.list()`, `.on(name, cb)` | none | yes, as published |
| `hub.store.get/set/list/remove` | `store` | no |
| `hub.submit(data)` | `submit` | yes, held for the owner |
| `hub.files.list/read/write/remove` | `files` | no |
| `hub.ask(prompt, opts)` | `ask` | no |
| `hub.live(source, cb)` | `live` | no (silently does nothing) |
| `hub.query(kind)` | `query`, owner grants | no |

`hub.shared` is true on an outside link. `hub.artifact` is `{id, title, version, latest, capabilities, readOnly}`.

## Datasets: numbers pushed in from outside the page

```js
hub.data.on('readings', (rows, info) => draw(rows || []));   // now, and on every change
const stop = hub.data.on('*', (value, info) => {});           // all; info.name says which
```

- The page only reads them. You write them with `miracle.py data` or `artifact.data`.
- `on` returns a stop function. `value` is undefined when the dataset was removed.
- Before the first data arrives nothing is called, so the page needs a quiet empty state ("No readings yet"), never an error.
- `viz.chart` takes a dataset name and does all this itself.

## Store: what the reader sets

```js
const kept = await hub.store.get('ticked') ?? [];
await hub.store.set('ticked', kept);
```

Shared by everyone who opens the page in the hub. 256 KB a value, 5 MB and 1000 keys a page. Always `.catch()`: it refuses for someone who may only read, and on an outside link.

## Submit: a form that does something

```js
try { const r = await hub.submit({ dish: 'Lasagne', people: 6 }); say(r.status === 'waiting' ? 'Sent. The owner will see it.' : 'Saved.') }
catch (e) { say('Not sent: ' + e.message) }
```

What happens with it is `onSubmit` in `artifact.json`:

| `onSubmit` | Result |
|---|---|
| `{"do": "note", "notebook": "Meals"}` | A note |
| `{"do": "senior", "project": "kitchen"}` | Wakes that project's coordinator |
| `{"do": "errand", "project": "kitchen", "title": "Order parts"}` | Starts work: at once when the owner submits, by a card for anyone else |
| `{"do": "resume", "errand": "err_..."}` | Goes back to a waiting errand |

A form sent from an outside link waits in the page's inbox until the owner lets it in. An agent cannot read that inbox.

## Ask: the local model

```js
const r = await hub.ask('Suggest a swap for ' + name, { maxTokens: 200 });  // r.text
```

Only for a signed-in person, only when they press something, never on load. It takes seconds: show that it is working. Treat the answer as text (`textContent`).

## Files, live, query

- `hub.files.write('photo.jpg', blob)`, `.read(name, {as: 'blob'})`: 5 MB a file, 50 MB a page.
- `hub.live('errand.*', ev => {})` follows the hub's event feed. For numbers prefer datasets.
- `hub.query('projects')` reads live hub state (`projects, errands, notes, watchtowers, vigil, costs, remembrance`). An agent cannot grant it. Push what the page needs as a dataset instead.
