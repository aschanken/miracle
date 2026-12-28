# Sharing

Read this before asking for any share.

## Which kind

| Who should see it | Ask for |
|---|---|
| Someone with an account in this hub | `share ID people --with NAME` (or `NAME:edit`). The list replaces the one before: name everyone who keeps it |
| Anyone else, for a while | `share ID open --hours N`. An address on the public internet, 1 to 168 hours, that closes by itself |
| Everyone who can already see the project | Nothing. Publish with that project as `scope` |

Give the shortest time that does the job, and a `--why` that names the person and the purpose. The owner sees that sentence on the card as your words.

## Before asking for an outside link

Read the page with `miracle.py read ID` as a stranger. Anyone with the address can read it, and pass it on. Take out, or put to the owner in the `--why`:

- full names, children, faces, home address, phone numbers, email addresses
- when the house is empty: trips, shifts, routines
- account, policy, serial and licence numbers, balances
- machine names, internal addresses, tokens, paths
- anything somebody wrote in confidence

Datasets go out with the page, all of them, including fields the page does not draw. Look inside `data/` too. Remove what should not leave with `miracle.py data ID NAME --remove`.

## What changes outside

- `hub.data` gives the numbers as they were when the owner said yes. They do not follow the hub.
- `hub.store`, `hub.files`, `hub.ask` and `hub.query` refuse. `hub.live` does nothing.
- `hub.submit` works, ten a minute; what visitors send waits in the inbox for the owner.
- `miracle.py check` tries the page this way as well: errors "on a shared link" are these.

## After asking

| `share ID` says | Means |
|---|---|
| `waiting` | The card has not been answered. Do not ask again |
| `done`, with an address | Open. `not reachable yet` can last some minutes |
| `declined` | The owner said not now. Leave it |
| `failed (... changed after ...)` | You published after asking. Ask again, once |
| `failed (...)` for another reason | Tell the owner the reason |
| `which is behind: use publish` | The link shows an older version. `share ID publish --why "..."` asks to update it |

To end one early: `share ID close`. Give people the address only after the owner has said yes, and only the people it was for.
