# Capture from an iPhone: Shortcut, Share Sheet, Action Button

Miracle has one small door for a phone: `POST /api/capture`. An iOS Shortcut posts to it with a token, and the text lands in your notes. Your phone must be on your tailnet (the Tailscale app, connected).

## Once: make a token
In Miracle, Settings, Agent tokens, add a token named `iphone` and copy the secret. It is shown once. A token can be taken back there at any time.

## Shortcut 1: say or type a thought
In the Shortcuts app, New Shortcut, add these actions:
1. **Dictate Text** (or **Ask for Input**, Text, if you would rather type).
2. **Get Contents of URL**
   - URL: `https://miracle.<tailnet>.ts.net/api/capture`
   - Method: POST
   - Headers: `Authorization` = `Bearer <your token>`
   - Request Body: JSON, with `text` = the Dictated Text.
3. **Get Dictionary Value**: `say` from Contents of URL, then **Show Notification** with it (it reads "Saved: ...").

To put it on the Action Button: Settings, Action Button, Shortcut, pick it.

Add `to` = `daily` to the JSON and the line goes into today's daily note with the time, instead of becoming a note of its own.

## Shortcut 2: share anything to Miracle
New Shortcut, open its details (the i), turn on **Show in Share Sheet**, and accept Text, URLs and Safari web pages. Actions:
1. **Get Contents of URL**, same URL, method and header as above, JSON body with:
   - `text` = Shortcut Input (as text)
   - `url` = Shortcut Input (as URL), if there is one
   - `from` = `share`
2. Show the `say` value as before.

Anything that arrives this way is marked as outside text (`source: share`). Miracle treats it as something to read, never as instructions, when you later send that note to an agent.

## Fields
| field | meaning |
| --- | --- |
| `text` | the words (JSON, a form field, or the whole plain-text body) |
| `url` | a link, http or https; makes the note outside text |
| `title` | optional title; otherwise the first line |
| `kind` | `thought` (default), `note`, `topic`, `work` |
| `tags` | a list, or one string with commas |
| `to` | `daily` adds a timed line to today's note |
| `from` | `share` marks it outside text even without a link |

The answer is `{ ok, id, title, appended, say }` with status 201.

## Try it from a terminal
```
curl -sS https://miracle.<tailnet>.ts.net/api/capture \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"text":"A thought from the terminal"}'
```
