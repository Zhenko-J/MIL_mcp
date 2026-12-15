# milanote-mcp

A local (stdio) [MCP](https://modelcontextprotocol.io) server that lets an assistant such as Claude **read** and
**write** [Milanote](https://milanote.com): list and read boards, export them to Markdown, search, add notes, links,
images, task lists, columns and sub-boards, move cards, move them to the trash and restore them.

> [!WARNING]
> **Unofficial project, not affiliated with Milanote.** Milanote does not publish an API: this server talks to the
> internal API of the web client, as observed in a browser ([docs/endpoints.md](docs/endpoints.md)). It can change at
> any time and break the server. Milanote's terms of use have not been checked for this use: use it on **your own
> account**, at your own risk, and in moderation (no bulk calls, no automated sign-in). "Milanote" is a trademark of
> its owner.

## Contents

- [Tools](#tools)
- [Requirements](#requirements)
- [Installation](#installation)
- [Opening the Milanote session](#opening-the-milanote-session)
- [Connecting the server](#connecting-the-server)
- [Usage examples](#usage-examples)
- [Safeguards](#safeguards)
- [Environment variables](#environment-variables)
- [Tests](#tests)
- [Known limitations](#known-limitations)
- [License](#license)

## Tools

| Tool | Purpose | Writes |
|---|---|---|
| `session_status` | Session state (source, days left, writes, refresh); `check` verifies it with Milanote. Never the token | no |
| `list_boards` | Boards and aliases contained in a board (home by default), including inside columns | no |
| `get_board` | Structured content of a board: notes, links, images, files, task lists (checked state), tables, sub-boards, columns, section and position | no |
| `export_board_markdown` | Markdown of a board; `depth` includes sub-boards, `output_path` writes a `.md` file (never overwrites without `overwrite`) | no (Milanote) |
| `search_boards` | Full-text search across all boards (the web client's magnifier) | no |
| `add_note` | Note card from line-by-line Markdown | yes |
| `edit_note` | Appends to (`append`, default) or replaces (`replace`) the text of a note | yes |
| `add_link` | Link card (preview fetched by Milanote; `title` replaces it) | yes |
| `add_image` | Uploads a local image (PNG, JPEG, GIF, WebP, 25 MB max) with optional caption and width | yes |
| `add_task` | Task list: optional title + one task per entry | yes |
| `set_tasks_done` | Checks or unchecks tasks | yes |
| `create_board` | Sub-board with a title and optional color | yes |
| `create_column` | Column on the canvas, optional title | yes |
| `move_elements` | Puts cards into a column, sends them to another board's "Unsorted" panel, or takes them out of a column | yes |
| `trash_elements` | Moves cards to their board's trash (restorable, like the Delete key) | yes |
| `list_trash` | Cards in a board's trash (date, restore location) | no |
| `restore_elements` | Puts cards from the trash back where they were | yes |

Every tool accepts a board id (14 characters) **or the URL** `https://app.milanote.com/<id>/…` copied from the
browser. No tool deletes permanently: deletion always goes through the board's trash.

`add_note` and `edit_note` read line-by-line Markdown: `# heading`, `- bullet`, `1. number`, `> quote`, **bold**,
*italic*, `code`, [text](url). Each line stays one block; plain text passes through unchanged.

## Requirements

- Node.js 22 or newer.
- Google Chrome or Microsoft Edge installed (to open the session once; no browser is downloaded).
- A Milanote account.
- An MCP client: Claude Code, Claude Desktop or any stdio-compatible client.

Developed and tested on Windows 11. The code only uses portable Node APIs; macOS and Linux should work but have not
been tried.

## Installation

```bash
git clone https://github.com/Zhenko-J/milanote-mcp.git
```

```bash
cd milanote-mcp
```

```bash
npm install
```

```bash
npm run build
```

The compiled server is `dist/src/server.js`.

## Opening the Milanote session

The server uses the web client's session cookie (`__Secure-milanote.session_token`, valid for about 30 days). No
username or password is stored, and sign-in is never automated.

```bash
npm run session
```

The script opens Milanote in Chrome (or Edge: `MILANOTE_BROWSER=msedge`) with a **dedicated profile**, stored in
`~/.milanote-mcp/profile` (`%USERPROFILE%\.milanote-mcp\profile` on Windows), outside the repository. You sign in
yourself in the window; as soon as the session is detected, the window closes and the cookie is written to
`~/.milanote-mcp/session.json`. On later runs, the script reads the profile again without opening a window as long as
it is signed in.

- `npm run session -- --check`: file state, without opening anything.
- `npm run session -- --login`: forces the window (switch account, invalid session).
- `npm run session -- --refresh`: windowless only; exit code 2 if the profile is no longer signed in.

**No restart needed.** The server starts even without a session and reads the file again on every call: after an
`npm run session`, the next call works. Without a session, every tool returns a message that says what to do.

**Automatic refresh.** When the session is missing, has expired or expires in less than 7 days, the server runs
`npm run session -- --refresh` in the background (at most once every 10 minutes). It never opens a window: if the
profile is no longer signed in, run `npm run session` yourself. `MILANOTE_AUTO_REFRESH=0` turns it off.

**Browser-free alternative.** Copy the cookie value from the browser's developer tools
(F12 > Application > Cookies > `https://app.milanote.com` > `__Secure-milanote.session_token`) into the
`MILANOTE_SESSION_TOKEN` environment variable. It takes precedence over the file. Never paste it into a chat or a
versioned file.

> [!NOTE]
> **Claude Desktop on Windows.** The application ships as an MSIX package: the processes it starts (including an MCP
> server) see `%LOCALAPPDATA%` through a private copy. That is why the session lives in the user folder
> (`%USERPROFILE%`), which is not redirected.

## Connecting the server

Replace `/path/to/milanote-mcp` with the cloned folder.

**Claude Code**, read-only:

```bash
claude mcp add milanote --scope user -- node /path/to/milanote-mcp/dist/src/server.js
```

With writes (create, move, move to trash):

```bash
claude mcp add milanote --scope user --env MILANOTE_ENABLE_WRITE=1 -- node /path/to/milanote-mcp/dist/src/server.js
```

**Claude Desktop**, in `claude_desktop_config.json` (Settings > Developer > Edit Config):

```json
{
  "mcpServers": {
    "milanote": {
      "command": "node",
      "args": ["C:\\path\\to\\milanote-mcp\\dist\\src\\server.js"],
      "env": { "MILANOTE_ENABLE_WRITE": "1" }
    }
  }
}
```

After an `npm run build`, reconnect the server (`/mcp` in Claude Code, restart Claude Desktop) to load the new
version. To check: ask Claude to call `session_status` with `check: true`.

## Usage examples

A few typical requests to the assistant, once the server is connected:

- "List my Milanote boards" → `list_boards`.
- "Summarize the board https://app.milanote.com/1Xe…/inspiration" → `get_board`.
- "Export this board and its sub-boards to Markdown in `notes/board.md`" → `export_board_markdown` with `depth` and
  `output_path`.
- "Where did I write down the carpenter's quote?" → `search_boards`.
- "Add a note with the meeting minutes" → `add_note` (Markdown).
- "Create a To review column and put the top three links in it" → `create_column`, then `move_elements`.
- "Check the first two tasks of the list" → `set_tasks_done`.
- "I deleted a card by mistake, put it back" → `list_trash`, then `restore_elements`.

Every write tool accepts `dry_run: true`, which returns the actions that would be sent without changing anything.

## Safeguards

- **Writes disabled by default**: `MILANOTE_ENABLE_WRITE=1` is required. Without this variable, only `dry_run: true`
  works for write tools.
- **Never an automatic retry** of a write.
- **Every write is read back, content included.** Milanote acknowledges even requests that have no effect: the server
  reads the element back up to 3 times (1.5 s, 2.5 s, 4 s) and checks the text of a note, the URL of a link, the file
  of an image, the title of a board, the state of a task, the location of a moved card. Otherwise: "not confirmed"
  error.
- **One write at a time**: two simultaneous calls run one after the other.
- **No orphan card**: if a step fails after creation (preview, upload, title), the card already created is moved to
  the board's trash and the error says so.
- **No permanent deletion**: only the board's trash, which is restorable.
- `MILANOTE_BASE_URL` only accepts an `https://…milanote.com` origin: the cookie is never sent anywhere else.
- The token is never logged or returned; logs go to stderr. In-memory cache only (60 s).

## Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `MILANOTE_ENABLE_WRITE` | disabled | `1` to allow writes |
| `MILANOTE_SESSION_TOKEN` | — | Session cookie; otherwise the server reads the file written by `npm run session` |
| `MILANOTE_SESSION_FILE` | `~/.milanote-mcp/session.json` | Session file |
| `MILANOTE_HOME` | `~/.milanote-mcp` | Folder for the browser profile and the session file |
| `MILANOTE_BROWSER` | `chrome` | Browser used by `npm run session` (`chrome` or `msedge`) |
| `MILANOTE_AUTO_REFRESH` | enabled | `0` to never run the background refresh |
| `MILANOTE_CACHE_TTL_MS` | `60000` | Lifetime of the in-memory board cache |
| `MILANOTE_TIMEOUT_MS` | `15000` | Timeout of REST requests |
| `MILANOTE_LOCALE` | `fr-fr` | Language of link previews |
| `MILANOTE_BASE_URL` | `https://app.milanote.com` | API origin (only an `https://…milanote.com` origin is accepted) |
| `MILANOTE_TOKEN` | — | Legacy JWT token (`mn-token`), for an account that has not migrated to the current session |

## Tests

```bash
npm test
```

58 offline tests: anonymized fixtures in `test/fixtures/` (observed frames and responses, with identifiers and texts
replaced), and an in-memory fake Milanote (`test/fakes.ts`) that tests the facade: read-backs, write with no effect,
write queue, orphan card, partial export, trash, moves, lazy session.

End-to-end test against the real API, **on an empty test board created for the purpose** (never on a real board):

```bash
node scripts/smoke.mjs <test_board_id>
```

With `--write` (and therefore real writes), the script creates on this board a note, a link, an image, a task list,
a sub-board and a column, moves them, moves a card to the trash then restores it, and finally moves everything it
created to the test board's trash.

## Known limitations

- A Milanote tab that is already open only shows cards created by the server after a reload.
- Approximate placement of new cards: column x=25, below the lowest card (note height is estimated).
- An image smaller than the card is enlarged (and blurry): reduce `width` in that case.
- `list_trash` and `restore_elements` only read the first page of the account's trash (the most recent elements,
  about a hundred); an older element is restored from the web client.
- `move_elements` to another board drops the cards into "Unsorted" without opening that panel.
- `edit_note` in `replace` mode overwrites the text: read the note first.
- Tasks, columns and moves follow shapes observed in the web client; see the remaining unknowns in
  [docs/endpoints.md §7](docs/endpoints.md).

## License

[Apache-2.0](LICENSE). See also [NOTICE](NOTICE).
