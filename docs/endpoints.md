# Milanote: observed internal API (step 1 of the milanote-mcp project)

Captured on 2026-10-08, Milanote web client `3.18.136`, personal account, test board **MCP-TEST**.
Method: Playwright MCP (network, WebSocket frames through an `addInitScript` hook) and static analysis
of the JS bundles from `static.milanote.com` (local copy, text search). REA could **not** be used in this session:
the Milanote origins were not allowed (see "Unknowns").

Source legend: **[obs]** observed on the network · **[stat]** read in the JS bundle, not executed · **[inf]** inference.

Anonymized fixtures: `test/fixtures/` (ids replaced consistently, real texts masked, no secrets).
The `ws-*` fixtures and `rest-board-mcp-test.json` keep the texts, all fictitious, typed on the test board.

---

## 1. Decision gate verdict: writes go through **WebSocket**

| Operation | Channel | Detail |
|---|---|---|
| Read (boards, elements, user) | REST `GET /api/…` | [obs] |
| Create / update / delete elements | **socket.io**, `action` event | [obs] `ELEMENT_CREATE`, `ELEMENT_UPDATE`, `ELEMENT_SET_TYPE`; [stat] `ELEMENT_DELETE`, `ELEMENT_MOVE`… |
| Link preview (unfurl) | REST `POST /media-service/api/link` | [obs] called between creation and `ELEMENT_SET_TYPE` |
| Image upload | REST `POST /api/elements/attachments/presign`, then S3 `PUT` | [obs] metadata then written over WebSocket |

**Consequence for the plan.** A write client has to speak socket.io (Engine.IO v4): authenticated connection,
emit `42["action",{…}]` and wait for the acknowledgement `43[{"status":200}]`.
**Decision (2026-10-08): add the `socket.io-client` dependency** to the "MCP SDK + zod" scope. It handles the
full protocol (ping/pong, ack, reconnection); in Node, it accepts `extraHeaders: { cookie: "mn-token=…" }`.

**Write validated from Node (2026-10-08)** [obs]: a single native Node 24 WebSocket connection with the `mn-token`
cookie, without a WAF token or permission `tokens`, then `ELEMENT_CREATE` of a `CARD`. Acknowledgement 200, and the
element is **found again** by `GET /api/elements` on MCP-TEST, in section `CANVAS` (id `…NODEts01`, `clientId` freely
chosen).

⚠️ The `{"status":200}` acknowledgement **proves nothing**: the server answers 200 to a connection and to an
`update-channels` **without a cookie**, and `POST /api/actions` answers `success:true` without creating anything. The
MCP must always **read back over REST** after a write to confirm it.

Discarded option: **`POST /api/actions`** with `{action}` [stat] (the client only uses it for a navigation action).
Tested once on 2026-10-08 on MCP-TEST [obs]: `ELEMENT_CREATE` of a `CARD` (id `…RESTts01`, payload modelled on the
WebSocket capture, without `tokens`, `deviceId` or `sessionId`). Response `200 {"success":true}`, but **nothing is
created**: the element is missing from the board and `GET /api/elements?ids=…` answers `BOARD_NOT_FOUND`. The server
accepts the call without applying it; the endpoint seems reserved for side actions (navigation, analytics). A missing
field cannot be ruled out, but a "success" that writes nothing makes this route unusable: **writes go through
socket.io**.

Falling back to a read-only v1 remains possible: all reads are REST.

---

## 2. Authentication

| Item | Value / shape | Source |
|---|---|---|
| Session token | JWT HS256, claims `_id`, `rootBoardId`, `role`, `platform`, `iat`; **no `exp`** | [obs] |
| Transport #1 | `Authorization: Bearer <JWT>` header (copy in `localStorage.token`) | [obs] |
| Transport #2 | **HttpOnly** cookie `mn-token` (same JWT, session cookie) | [obs] |
| REST with cookie only | `GET /api/boards?ids=…` → 200 without a Bearer header | [obs] |
| Socket.io | authenticated by the `mn-token` cookie; URL `wss://app.milanote.com/socket.io/?userId=<userId>&EIO=4&transport=websocket` | [obs] |
| `accept-version: 3.18.136` | sent by the client, **not required** (200 without it) | [obs] |
| AWS WAF | `aws-waf-token` cookie (~4 days) and `x-aws-waf-token` header; JS challenge `awswaf/…/challenge.compact.js`. It protects `static.milanote.com` (curl → challenge page), but **not the API or the socket**: from Node, without a WAF token and with the default UA, `users/me`, `boards`, the handshake and the socket.io connect answer normally | [obs] |
| Socket without cookie | connection and `update-channels` acknowledged with 200 **even without a cookie**: authentication is checked when actions are processed, not on connection | [obs] |
| Migration in progress | calls to `auth/upgrade-better-auth-session` / `downgrade-…`, "legacy token" versus "Better Auth session" | [stat] |
| Sign-in | `POST /api/auth/login` (invisible reCAPTCHA and WAF on the page): **do not automate** | [obs] |

**Environment variables to plan for** (adjustment to the brief): a single one, `MILANOTE_TOKEN` (the JWT, read from
the `mn-token` cookie or from `localStorage.token`), used as `Authorization: Bearer` for REST and as the `mn-token`
cookie for the socket. Neither a WAF token nor a particular user agent is needed (tested from Node on 2026-10-08).

### Better Auth migration observed on 2026-10-09 (client `3.18.137`) [obs]

The day after the capture, the account had moved to the new session:

| Item | Value / shape |
|---|---|
| Session cookie | **`__Secure-milanote.session_token`**, HttpOnly, Secure, 79 characters (not a JWT), expires after ~30 days (seen: 2026-11-10) |
| `mn-token`, `localStorage.token` | **absent**; `localStorage.betterAuthSessionUser` holds `{_id, rootBoardId}` |
| REST calls | **no `Authorization` header**; cookie only (`withCredentials`), plus `accept-version` and `x-aws-waf-token` |
| After sign-in | `POST /api/auth/upgrade-better-auth-session` |
| Socket.io | same URL (`?userId=…&EIO=4&transport=websocket`); from Node, the Better Auth cookie in `extraHeaders` is enough: the 5 writes of the smoke test are confirmed |
| From Node | REST and socket work with this cookie alone, without a WAF token (full smoke test, read + 5 writes) |

Consequence: the server accepts `MILANOTE_SESSION_TOKEN` (value of this cookie, `session` mode) first, and keeps
`MILANOTE_TOKEN` (`jwt` mode) as a fallback. In `session` mode, `userId` and `rootBoardId` are read once from
`GET users/me`.

Since v0.9 (2026-11-16), the session file lives in `%USERPROFILE%\.milanote-mcp\`: under `%LOCALAPPDATA%`, the
processes started by the Claude application (MSIX package) read a redirected, expired private copy, not the file
written by `npm run session` (see README). The server reads this file again on every call and starts even without a
session.

Permission tokens (`tokens: ["<JWT>", …]`, claims `permissionIds`, `aclIds`) come from
`GET /api/permissions/token/?ids=…&elementIds=…`. They are used for shared or public boards; the client attaches them
to every action.

---

## 3. Reads (REST, base `https://app.milanote.com/api/`)

| MCP tool | Request | Response | Fixture |
|---|---|---|---|
| (bootstrap) | `GET users/me` | `{user:{_id, rootBoardId, quickNotesRootId, clientId, clientTick, …}, elements:{<rootBoardId>: BOARD}}` | `rest-users-me.json` |
| `list_boards` | `GET boards?ids=<rootBoardId>&loadAncestors=true` | `{elements:{<id>: element}, childrenReturned:{<id>:true}, boardIds, elementCount, …}`: board **and children** | `rest-boards-home.json` |
| `get_board` | `GET boards?ids=<boardId>&excludeSelf=false&loadAncestors=true` | same shape; includes the `CANVAS` and `INBOX` ("Unsorted") sections | `rest-board-mcp-test.json` |
| (column contents, etc.) | `GET elements?ids=<id,id,…>&loadAncestors=true[&tokens=<JWT>]` | `{elements:{…}, errors:{<id>:{code:"BOARD_NOT_FOUND"…}}}` | `rest-elements-batch.json` |
| (cache freshness) | `GET boards/modified?ids=<id,…>` | `{modifiedTimes:{…}}` | — |
| `search_boards` (P2) | `GET boards/search?query=<text>&offset=0&sort=viewed&locale=fr-FR` (the web client's magnifier) | [obs] 2026-10-09: `{offset, total, size, results:[{_id, board:<BOARD>, modifiedTime, viewedTime, score, elementCounts, ancestors:[{_id,title}], innerHits:[{_id, elementType, content:["[hit]MCP[/hit]-TEST"], labels}], ownerId, userIds}], sort, timestamp}`. With `sort=relevance`, `results` is empty. | `rest-boards-search.json` |
| `list_trash`, `restore_elements` | `GET users/me/trash?other-users=false` (opening the Trash panel, captured on 2026-11-16) | `{totalCount, hasMore, earliestTimestamp, earliestId, elements:{<id>: element}, comments}`: trash of the **whole account**, most recent first; `location:{parentId:"<boardId>-trash", section:"TRASH", position:{addedDate, restoreLocation:{parentId, section, position}}}`. An element in the trash is **unreadable** through `GET elements?ids=` (`errors.<id>.code = "BOARD_DELETED"`, 404); `GET boards?ids=<boardId>-trash` returns nothing | — |
| `export_board_markdown` (P1) | **No dedicated call**: Markdown rendered client-side (`src/export/markdown.ts`) from `GET boards?ids=…` per board, breadth-first down to `depth` (25 boards max). The server export `POST export/<elementId>` `{format, fileType, quality, includeChildBoards, locale, timezone}` [stat] remains unverified | — | — |

Notes:
- Columns (`COLUMN`) and aliases (`ALIAS`, `content.linkTo`) appear in the response; their contents may need an
  extra `GET elements?ids=…`, judging by what the client does [obs].
- An element placed **in a column** has `location.parentId = <column id>` and `section: "INBOX"`, with a position
  `{index, score}` instead of `{x, y}` [obs]. A board's `INBOX` section, on the other hand, is "Unsorted".
- `GET users/me` also returns `user.local.password` (hash) and `otToken`: **never return this raw response** from an
  MCP tool.

### Element model (for the Zod schemas)

```
{ id, _id, elementType, location:{ parentId, section, position:{x,y,score}|{index,score} },
  content:{…depends on the type…}, acl:{<userId>:number}, meta:{creator, createdTime, modifiedTime, modifiedBy, platform, versionId}, __v }
```

- `elementType` [stat]: `ALIAS BOARD COLUMN CARD LINK LINE IMAGE FILE COMMENT_THREAD TASK_LIST TASK CLONE SKETCH ANNOTATION COLOR_SWATCH DOCUMENT TABLE` (+ internal `SKELETON`, `UNKNOWN`).
- `location.section` [stat]: `CANVAS INBOX TRASH DELETED ATTACHED QUICK_NOTES`.
- Content by type [obs]:
  - `BOARD`: `title, icon{type:"mn-svg"|"string",…}, color, secondaryColor, defaultColorPalette[], inbox:"OPEN"|"CLOSED"`.
  - `CARD` (note): `textContent` = **ProseMirror document** (see §5).
  - `LINK`: `url, mediaType, link{url,title}, provider{url,name,display}, caption` (ProseMirror) `, showCaption`.
  - `IMAGE`: `image{width,height,original,regular,large,huge,thumb,primaryColor,transparent}, attachmentId, file{type,ext,mime,filename,size}`.

---

## 4. Writes (socket.io, `action` event)

Emitted frame: `42<n>["action", <payload>]`, server acknowledgement `43<n>[{"status":200}]` [obs].
Common payload fields [obs] [stat]:

```
type, timestamp (ms), sync:true,
user:{ _id, clientId, clientTick }, deviceId:"mdid-…", sessionId:"msid-…",
channels:[<parent boardId>, …], tokens:[<permission tokens>], activity:{track, boardId, elementTypes?}
```

### Id generation (client-side) [stat] [obs]

`id = base62(floor(Date.now()/1000)) [6 chars] + clientId [6 chars] + base62(tick % 3844) [2 chars, padded with 0]`
(base62 alphabet `0-9a-zA-Z`). The server accepts a length of 14 or 15 and a timestamp after 2016-02-29.
The `clientId` is provided by the server (`users/me`) and **changes on every load**; `clientTick` increments with
every id. Checked against a real captured id (2026-10-08T14:25:40Z, tick 814); an example of the same shape:
`1XeP40TeStCld8` = `1XeP40` (seconds) + `TeStCl` (client) + `d8` (tick 814).

### Captured scenarios (all on MCP-TEST)

| MCP tool | Observed sequence | Fixtures |
|---|---|---|
| `create_board` (P2) | `ELEMENT_CREATE {elementType:"BOARD", location:{parentId, section:"CANVAS", position}, content:{title:null,…}}` then `ELEMENT_UPDATE {updates:[{id, changes:{title, icon, color}}]}` | `ws-02`, `ws-03` |
| `add_link` (P0) | 1. `ELEMENT_CREATE {elementType:"LINK", content:{url:null}}` → 2. REST `POST /media-service/api/link {url, elementId, environmentFolder:"p", userId, locale}` → 3. `ELEMENT_SET_TYPE {id, elementType:"LINK", changes:<unfurl response: link, provider, mediaType, image, caption, showCaption>}` | `ws-04`, `http-media-link-*`, `ws-05` |
| `add_note` (P0) | `ELEMENT_CREATE {elementType:"CARD", content:{textContent:null}}` then `ELEMENT_UPDATE {changes:{textContent:<doc>}, meta:{modifiedVersionId, versionId}}` | `ws-06`, `ws-07` |
| `restore_elements` | `ELEMENT_MOVE_MULTI {moves:[{id, location:<restoreLocation read from the trash>, from:{parentId:"<boardId>-trash", section:"TRASH", position:{addedDate, restoreLocation}}}], moveOperation:"DROP", monitoring:{operation:"DROP"}, activity:{sourceBoardId:"<boardId>-trash", destinationBoardId:<boardId>, …}, channels:[<boardId>]}` (card dragged out of the Trash panel, 2026-11-16) | `ws-11` |
| `create_column` | `ELEMENT_CREATE {elementType:"COLUMN", location:{section:"CANVAS", position:{x,y,score}}, content:{title:null}}` ("Column" tool dragged onto the canvas) then `ELEMENT_UPDATE {updates:[{id, changes:{title}}]}` (double-click on the title) | `ws-12`, `ws-15` |
| `move_elements` (column) | `ELEMENT_MOVE_MULTI` "DROP" to `{parentId:<column>, section:"INBOX", position:{index, score}}` (empty column: `{index:0, score:0}`) | `ws-13` |
| `move_elements` (other board) | `ELEMENT_MOVE_MULTI` "DROP" to `{parentId:<target board>, section:"INBOX", position:{index, score}}` (card released quickly on the sub-board card; hovering for about 1 s opens the board instead of dropping), `channels:[<target>, <source>]`; the client then sends `ELEMENT_UPDATE` of the target board `{inbox:"OPEN", inboxAutomaticOpenTimestamp}` (display only, not reproduced) | `ws-14`, `ws-14b` |
| `trash_elements` | `ELEMENT_MOVE_MULTI {moves:[{id, location:{parentId:"<boardId>-trash", section:"TRASH", position:{addedDate, restoreLocation:<from>}}, from:<current location>}], moveOperation:"TRASH", monitoring:{operation:"TRASH"}, activity:{sourceBoardId, destinationBoardId, elementTypes}}` (Delete key, captured on 2026-10-09; validated on 10 cards at once) | `ws-10` |
| `add_image` (P1) | 1. `ELEMENT_CREATE {elementType:"IMAGE", location:{section:"INBOX", position:{index,score}}, content:{image:null}}` → 2. REST `POST /api/elements/attachments/presign {filename, contentType, elementId, fileType:"image", imageType:"ELEMENT", fileSize}` → `{presignedUrl}` → 3. `PUT <presignedUrl>` (S3 `milanote.s3-accelerate.amazonaws.com/p/images/<elementId>/<folder>/<filename>`, expires after 30 min) → 4. `ELEMENT_UPDATE {changes:{image:{width,height,original,transparent}, file:{type,ext,mime,filename,size,lastModified}}}` | `ws-08`, `http-presign-*`, `ws-09` |

Notes:
- An image imported through the "Images" menu lands in the board's **INBOX** section ("Unsorted"); a drag and drop
  would place it on `CANVAS` [inf]. For the MCP, create it directly on `CANVAS` with a position.
- `ELEMENT_UPDATE` carries `meta.versionId` in the format `<sessionId without "msid-">-<n>` [obs]; exact role
  (concurrency control?) unknown.
- The server also relays other users' actions (`USER_ACTIVITY_HEARTBEAT`, `USER_DISCONNECT`): ignore them.
- Inventory of `ELEMENT_*` action types [stat]: `CREATE, UPDATE, DIFF_UPDATE, SET_TYPE, DELETE, MOVE, MOVE_MULTI, MOVE_AND_UPDATE, DUPLICATE, CONVERT_TO_CLONE, UPDATE_ACL, …`.

---

## 5. Rich text (notes, captions)

**ProseMirror/TipTap** JSON format [obs]:

```json
{"type":"doc","content":[
  {"type":"paragraph","attrs":{"key":"be7iQ","textAlign":"left"},"content":[{"type":"text","text":"Title"}]},
  {"type":"paragraph","attrs":{"key":"ZsLwN","textAlign":"left"},"content":[
     {"type":"text","text":"Text "},{"type":"text","marks":[{"type":"bold"}],"text":"bold"}]}]}
```

- `attrs.key`: 5 random characters per block [obs] (generated client-side; whether uniqueness is required is unknown).
- A note has no separate "title" field: the title is the first paragraph [obs]. Heading and list styles probably
  exist [inf], but were not captured.

---

## 6. Other endpoints found in the bundle (not triggered)

[stat], method when readable, paths relative to `/api/`:

| Area | Endpoints |
|---|---|
| Boards / elements | `boards`, `boards/modified`, `boards/search`, `boards/{id}/password-pre-fetch`, `elements`, `elements/counts`, `POST elements/duplicate`, `elements/{id}/clones`, `elements/{id}/editors`, `elements/{id}/views`, `PUT elements/{id}/owner`, `PUT elements/{id}/permissions`, `PUT/DELETE elements/{id}/publish`, `PUT/DELETE elements/{id}/public-edit` |
| Files / media | `POST elements/attachments/presign`, `elements/attachments/track-download`, `POST image`, `POST image/resize`, `POST image/thumb`, `images/search`, `images/remove-background/`, `/media-service/api/link` |
| Actions | `POST actions` (see §1: answers 200 without applying an `ELEMENT_CREATE`) |
| Export | `POST export/{id}`, `POST export/{id}/bulk`, `POST export/{id}/zip` |
| Comments / labels | `comments`, `comments/threads`, `labels`, `labels/{id}/usage` |
| Permissions | `permissions/token/`, `permissions/token/{id}`, `permissions/board/{id}` |
| User | `users`, `users/me`, `users/me/app-init`, `users/me/counts`, `users/me/history`, `users/me/subscription`, `DELETE/GET users/me/trash`, `users/activity` |
| Auth | `auth/login`, `auth/register`, `auth/clear-session`, `auth-v2/sign-out`, `auth/upgrade-better-auth-session`, `auth/downgrade-better-auth-session` |
| Misc | `version/status`, `locales`, `notifications`, `cms/{x}`, `ping`, `preview/{x}`, `payments/…` |

Permanent deletion probably goes through `ELEMENT_DELETE` [stat], not captured; moving to the trash (Delete key),
observed on 2026-10-09, goes through `ELEMENT_MOVE_MULTI` to `<boardId>-trash`, section `TRASH` (§4) [obs].

---

## 7. Remaining unknowns

| # | Unknown | Impact | How to resolve |
|---|---|---|---|
| 1 | ~~AWS WAF outside the browser~~ **Resolved**: REST API and socket.io reachable from Node without a WAF token; a socket write from Node is applied (§1, §2) | — | — |
| 2 | ~~Does `POST /api/actions` accept `ELEMENT_CREATE`?~~ **Resolved**: 200 `success:true` but nothing created (§1) | Writes over socket.io | — |
| 3 | ~~JWT lifetime and effect of the "Better Auth" migration~~ **Resolved** (2026-10-09): the account migrated, the JWT no longer exists; the Better Auth cookie expires after about 30 days (§2) | Monthly cookie renewal | — |
| 4 | Minimal `ELEMENT_CREATE` fields: **partly resolved**. `tokens` is unnecessary on a board you own; arbitrary `clientId`, `deviceId`, `sessionId` and `versionId` are accepted. Still to find out whether `meta`, `channels` and `activity` are mandatory | Client size | Controlled trials on MCP-TEST |
| 5 | Computation of `position.score` (65536, 131072, 2883584…) | Card placement | Reading the bundle (score function) |
| 6 | Role of `meta.versionId` / `modifiedVersionId` | Concurrent updates | Reading the bundle |
| 7 | Tasks (`TASK_LIST` / `TASK`) and ProseMirror heading or list blocks — **partly resolved** (2026-10-09): the read captures show `TASK` as a child of `TASK_LIST`, section `INBOX`, position `{index, score: index×65536}`, and the nodes `heading(level)`, `bulletList`, `orderedList`, `listItem`, `blockquote`, marks `bold`, `italic`, `link(href)`. `add_task` and the Markdown of `add_note` are built on them, **without a write capture** | Validity of the writes | `scripts/smoke.mjs --write`, then check the display |
| 8 | Formats of `POST export/{id}` (Markdown?) — **worked around**: `export_board_markdown` is rendered client-side (2026-10-09) | Rendering quality (Draft.js tables as raw text, task "done" state unknown) | Reading the bundle or a trial, if the server export becomes necessary |
| 12 | ~~`add_image`: creation on `CANVAS`, inferred `original` URL, caption modelled on `LINK`~~ **Resolved** (2026-10-09, smoke test): image displayed and caption rendered. **Width resolved** (2026-10-09): `content.width` is in grid units of **10 px** (measured: 34 → 338 px, 50 → 498 px, 20 → 198 px, border included); 34 is the width of a standard note (15 `CARD`s out of 29 in the captures, columns likewise). Without `width`, the card takes the image's natural width | — | — |
| 13 | `add_task`, `create_board`, Markdown of `add_note`: **validated** by the 2026-10-09 smoke test (checkable tasks, sub-board, bold/link/bullets rendered). ~~`search_boards` returns no results~~ **Resolved**: capture of the web client's magnifier, `sort=viewed` (not `relevance`); `sort` values accepted beyond `viewed`/`modified` not verified | — | — |
| 14 | **Checked state of a task** — **resolved** (2026-11-16): the web client shows a `TASK` as checked when `content.isComplete === true` (filled box, greyed text, checked with Playwright on MCP-TEST). `completed` + `completionTime`, present on old tasks (`captures/143-boards-children`), are accepted by `ELEMENT_UPDATE` but have no visible effect. `set_tasks_done` writes `{isComplete}` through `ELEMENT_UPDATE` (generic shape, not captured, read back) | — | — |
| 15 | `edit_note`: `ELEMENT_UPDATE {changes:{textContent}}` with `updates[].meta = {modifiedVersionId: <meta.versionId read>, versionId: <new>}` (shape of ws-07) — **validated** by the 2026-11-16 smoke test (append at the end of the note read back) | — | — |
| 16 | ~~Restore, move to another board, put into a column~~ **Resolved** (2026-11-16, Playwright capture by drag and drop on MCP-TEST): `ELEMENT_MOVE_MULTI` with `moveOperation:"DROP"` (§4, fixtures `ws-11` to `ws-15`). Reading the trash: `GET users/me/trash?other-users=false` (§3) | — | — |
| 18 | Next page of `GET users/me/trash` (`hasMore`, `earliestTimestamp`, `earliestId`): scrolling the Trash panel triggered no request during the capture | `list_trash` / `restore_elements` only see the ~100 most recent elements of the account | Capture the page 2 request (real scrolling in the panel, or reading the bundle) |
| 17 | `GET boards?ids=…&loadAncestors=true` also returns the board's **ancestors** (parent board, home): do not mistake them for sub-boards (fixed in `export_board_markdown` on 2026-11-16, which loaded the parent board on every export) | — | — |
| 9 | Rate limiting | Caution | Not measured; stick to single calls |
| 10 | Citable REA evidence (Evidence IDs), idle check (no polling outside the socket) | Traceability | Next session, once the origins are allowed (see the report) |
| 11 | Live broadcast: a Milanote tab that is already open does not show cards created from Node until reloaded. Should the `<boardId>-LIVE` channel be targeted too? | Convenience | Trial with `channels: [boardId, boardId-LIVE]` |
