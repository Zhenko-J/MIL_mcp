import fs from 'node:fs/promises';
import path from 'node:path';
import type { AuthSource, ResolvedAuth, Settings } from './config.js';
import { TtlCache } from './client/cache.js';
import { MilanoteAuthError, MilanoteError, MilanoteUnconfirmedWriteError, MilanoteWriteDisabledError } from './client/errors.js';
import { extractElementId, IdSource, isElementId } from './client/ids.js';
import { RestClient, type RestLike } from './client/rest.js';
import { ActionSocket, type Emit, type SocketLike } from './client/socket.js';
import {
  buildElementCreate,
  buildElementMove,
  buildElementSetType,
  buildElementTrash,
  buildElementUpdate,
  type ActionContext,
  type ElementLocation,
  type TrashMove,
} from './actions.js';
import { boardContent, isTaskDone, listBoards, nextCanvasPosition, summarizeElement, type BoardRef, type ElementSummary } from './board.js';
import { boardToMarkdown } from './export/markdown.js';
import { parseSearch, type SearchHit } from './search.js';
import { readImageInfo } from './image/dimensions.js';
import { ElementsResponseSchema, LinkUnfurlSchema, PresignResponseSchema, UsersMeSchema, type Element, type ElementsResponse, type PmNode } from './schema/element.js';
import type { RefreshState } from './session-refresh.js';
import { markdownToDoc } from './text/markdown.js';
import { docToText, textToDoc } from './text/prosemirror.js';
import { VERSION } from './version.js';

/** Read-backs after a write: successive delays (ms). The socket acknowledgement proves nothing (docs/endpoints.md §1). */
const CONFIRM_DELAYS_MS = [1_500, 2_500, 4_000];
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
const MAX_EXPORT_BOARDS = 25;
const DEFAULT_CARD_WIDTH = 34;
/** Palette sent by the web client when it creates a board (fixture ws-02). */
const DEFAULT_BOARD_PALETTE = ['#7db4c0', '#80c7ca', '#a8dadc', '#c9d4c7', '#e4d1b6', '#f09035', '#ed6c18'];

export interface WriteResult {
  dryRun: boolean;
  elementId: string;
  boardId: string;
  /** dry_run: actions that would be sent. Real write: only their count (`actionsSent`). */
  actions?: object[];
  actionsSent?: number;
  element?: ElementSummary;
  /** add_task: ids of the created tasks. */
  taskIds?: string[];
}

export interface SessionStatus {
  version: string;
  configured: boolean;
  source?: ResolvedAuth['source'];
  file?: string;
  expires?: string | null;
  daysLeft?: number;
  /** Result of `GET users/me` (only with `check`). */
  valid?: boolean;
  rootBoardId?: string;
  writesEnabled: boolean;
  autoRefresh: RefreshState;
  error?: string;
  hint?: string;
}

/** Session refresh (src/session-refresh.ts), injectable for tests. */
export interface RefresherLike {
  state: RefreshState;
  maybeRefresh(): void;
}

export interface MilanoteDeps {
  rest?: RestLike;
  socket?: SocketLike;
  /** Wait between read-backs; replaceable in tests. */
  sleep?: (ms: number) => Promise<void>;
  refresher?: RefresherLike;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});
const errMsg = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const normalizeText = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** Read/write facade used by the MCP tools. */
export class Milanote {
  private readonly rest: RestLike;
  private readonly socket: SocketLike;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly refresher?: RefresherLike;
  private readonly ids = new IdSource();
  private readonly boardCache: TtlCache<ElementsResponse>;
  private identity?: { token: string; value: Promise<{ userId: string; rootBoardId: string }> };
  /** Write queue: one real write at a time (board read, position, send, read-back). */
  private writeChain: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly settings: Settings,
    private readonly auth: AuthSource,
    deps: MilanoteDeps = {},
  ) {
    this.rest = deps.rest ?? new RestClient(settings, auth);
    this.socket = deps.socket ?? new ActionSocket(settings, auth);
    this.sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.refresher = deps.refresher;
    this.boardCache = new TtlCache(settings.cacheTtlMs);
  }

  // ---------------------------------------------------------------- session and identity

  /** Current session; along the way, triggers a background refresh if it is missing or expires soon. */
  private session(): ResolvedAuth {
    this.refresher?.maybeRefresh();
    return this.auth.current();
  }

  /** Account identity: known from the JWT, otherwise read from `GET users/me` (once per session). */
  whoami({ fresh = false } = {}): Promise<{ userId: string; rootBoardId: string }> {
    const s = this.session();
    if (s.userId && s.rootBoardId) return Promise.resolve({ userId: s.userId, rootBoardId: s.rootBoardId });
    if (this.identity && this.identity.token !== s.auth.token) this.boardCache.clear(); // other session: nothing from the old one
    if (fresh || !this.identity || this.identity.token !== s.auth.token) {
      const value = this.rest.get<unknown>('users/me').then((raw) => {
        const me = UsersMeSchema.parse(raw);
        return { userId: me.user._id, rootBoardId: me.user.rootBoardId };
      });
      const entry = { token: s.auth.token, value };
      this.identity = entry;
      value.catch(() => {
        if (this.identity === entry) this.identity = undefined; // retry on the next call
      });
    }
    return this.identity!.value;
  }

  /** Session state, never returning the token. `check` queries Milanote (`users/me`). */
  async sessionStatus({ check = false } = {}): Promise<SessionStatus> {
    const base: SessionStatus = {
      version: VERSION,
      configured: false,
      writesEnabled: this.settings.enableWrite,
      autoRefresh: this.refresher?.state ?? 'disabled',
    };
    let s: ResolvedAuth;
    try {
      s = this.session();
    } catch (err) {
      return { ...base, autoRefresh: this.refresher?.state ?? 'disabled', error: errMsg(err), hint: 'Run "npm run session" in the server folder.' };
    }
    const out: SessionStatus = { ...base, configured: true, source: s.source, autoRefresh: this.refresher?.state ?? 'disabled' };
    if (s.file) out.file = s.file;
    if (s.expires !== undefined) {
      out.expires = s.expires;
      if (s.expires) out.daysLeft = Math.floor((Date.parse(s.expires) - Date.now()) / 86_400_000);
    }
    if (check) {
      try {
        out.rootBoardId = (await this.whoami({ fresh: true })).rootBoardId;
        out.valid = true;
      } catch (err) {
        out.valid = false;
        out.error = errMsg(err);
      }
    }
    return out;
  }

  private async ctx(): Promise<ActionContext> {
    return { userId: (await this.whoami()).userId, ids: this.ids };
  }

  /** Accepts a Milanote id or URL. */
  boardIdOf(input: string): string {
    const id = extractElementId(input);
    if (!id) throw new MilanoteError(`Invalid board id: ${input} (expected a 14-character id or an app.milanote.com URL).`);
    return id;
  }

  // ---------------------------------------------------------------- reads

  async fetchBoard(boardInput: string, { fresh = false } = {}): Promise<ElementsResponse> {
    const boardId = this.boardIdOf(boardInput);
    this.session();
    const cached = fresh ? undefined : this.boardCache.get(boardId);
    if (cached) return cached;
    const raw = await this.rest.get<unknown>('boards', { ids: boardId, excludeSelf: false, loadAncestors: true });
    const resp = ElementsResponseSchema.parse(raw);
    if (!resp.elements[boardId]) throw new MilanoteError(`Board not found or not accessible: ${boardId}`, 404);
    this.boardCache.set(boardId, resp);
    return resp;
  }

  async listBoards(boardInput?: string): Promise<{ boardId: string; boards: BoardRef[] }> {
    const id = boardInput ? this.boardIdOf(boardInput) : (await this.whoami()).rootBoardId;
    return { boardId: id, boards: listBoards(await this.fetchBoard(id), id) };
  }

  async getBoard(boardInput: string): Promise<ReturnType<typeof boardContent>> {
    const id = this.boardIdOf(boardInput);
    return boardContent(await this.fetchBoard(id), id);
  }

  /**
   * Markdown of a board, rendered client-side from the REST reads. `depth` > 0 loads sub-boards
   * (aliases included) breadth-first, up to MAX_EXPORT_BOARDS calls. An unreadable sub-board
   * (deleted, shared then removed…) is only mentioned and listed in `skipped`; only the requested board is mandatory.
   */
  async exportBoardMarkdown(args: { boardId: string; depth: number }): Promise<{
    boardId: string;
    markdown: string;
    boardsExported: string[];
    truncated: boolean;
    skipped: { boardId: string; reason: string }[];
  }> {
    const rootId = this.boardIdOf(args.boardId);
    const boards = new Map<string, ElementsResponse>();
    const skipped: { boardId: string; reason: string }[] = [];
    const seen = new Set<string>();
    let frontier = [rootId];
    let truncated = false;
    for (let level = 0; level <= args.depth && frontier.length && !truncated; level++) {
      const next: string[] = [];
      for (const id of frontier) {
        if (seen.has(id)) continue;
        if (boards.size >= MAX_EXPORT_BOARDS) {
          truncated = true;
          break;
        }
        seen.add(id);
        let resp: ElementsResponse;
        try {
          resp = await this.fetchBoard(id);
        } catch (err) {
          if (id === rootId || err instanceof MilanoteAuthError) throw err;
          skipped.push({ boardId: id, reason: errMsg(err) });
          continue;
        }
        boards.set(id, resp);
        if (level < args.depth) {
          // Only the sub-boards placed on this board or in its columns: the response also contains the
          // ancestors (`loadAncestors`), which must not be walked.
          const containers = this.containersOf(resp, id);
          for (const el of Object.values(resp.elements)) {
            if (el.id === id || !['BOARD', 'ALIAS'].includes(el.elementType)) continue;
            if (!containers.has(el.location?.parentId ?? '') || !['CANVAS', 'INBOX', undefined].includes(el.location?.section)) continue;
            const target = (el.elementType === 'ALIAS' ? el.content.linkTo : el.id) as string | undefined;
            if (target && isElementId(target) && !seen.has(target)) next.push(target);
          }
        }
      }
      frontier = next;
    }
    const markdown = boardToMarkdown(rootId, { boards, depth: args.depth });
    return { boardId: rootId, markdown, boardsExported: [...boards.keys()], truncated, skipped };
  }

  /**
   * Server search `GET boards/search` (same call as the web client's magnifier, captured on 2026-10-09:
   * `sort=viewed`, `locale=fr-FR`). Returns boards with the matching elements. Never the raw response.
   */
  async searchBoards(args: { query: string; limit: number; sort?: 'viewed' | 'modified' }): Promise<{ query: string; total: number; hits: SearchHit[] }> {
    this.session();
    const raw = await this.rest.get<unknown>('boards/search', {
      query: args.query,
      offset: 0,
      sort: args.sort ?? 'viewed',
      locale: toBcp47(this.settings.locale),
    });
    const { total, hits } = parseSearch(raw);
    return { query: args.query, total, hits: hits.slice(0, args.limit) };
  }

  // ---------------------------------------------------------------- write mechanics

  private assertWritable(dryRun: boolean): void {
    if (!dryRun && !this.settings.enableWrite) throw new MilanoteWriteDisabledError();
  }

  /** One real write at a time: two simultaneous calls would compute the same element position. */
  private write<T>(dryRun: boolean, fn: () => Promise<T>): Promise<T> {
    this.assertWritable(dryRun);
    if (dryRun) return fn();
    const run = this.writeChain.then(fn, fn);
    this.writeChain = run.catch(() => undefined);
    return run;
  }

  /**
   * Reads elements back after a write until `check` reports nothing (at most 3 spaced read-backs).
   * `check` returns the reason for a failure (missing element, different content…) or undefined if the element matches.
   * Read-backs are reads: no write is ever sent again.
   */
  private async confirm(
    subject: string,
    ids: string[],
    check: (el: Element | undefined, id: string) => string | undefined,
  ): Promise<Map<string, Element | undefined>> {
    let problems: string[] = [];
    for (const delay of CONFIRM_DELAYS_MS) {
      await this.sleep(delay);
      const resp = ElementsResponseSchema.parse(await this.rest.get<unknown>('elements', { ids: ids.join(',') }));
      problems = [];
      const found = new Map<string, Element | undefined>();
      for (const id of ids) {
        const el = resp.elements[id];
        found.set(id, el);
        const why = check(el, id);
        if (why) problems.push(`${id}: ${why}`);
      }
      if (problems.length === 0) return found;
    }
    throw new MilanoteUnconfirmedWriteError(subject, `after ${CONFIRM_DELAYS_MS.length} read-backs (${problems.slice(0, 3).join('; ')})`);
  }

  /** Read-back of a single element, with its summary. */
  private async confirmOne(id: string, check: (el: Element) => string | undefined): Promise<ElementSummary> {
    const found = await this.confirm(`element ${id}`, [id], (el) => (el ? check(el) : 'not found'));
    return summarizeElement(found.get(id)!);
  }

  /**
   * Steps that follow a creation: on failure, the element already created (acknowledged) is moved to the board's trash
   * (restorable) instead of being left empty. This is not a retry: the error is always returned.
   */
  private async afterCreate<T>(
    emit: Emit,
    ctx: ActionContext,
    boardId: string,
    created: TrashMove[],
    step: () => Promise<T>,
  ): Promise<T> {
    try {
      return await step();
    } catch (err) {
      let cleaned = false;
      try {
        await emit(buildElementTrash(ctx, { boardId, moves: created }));
        cleaned = true;
      } catch {
        cleaned = false;
      }
      const what = created.map((m) => m.id).join(', ');
      throw new MilanoteError(
        `${errMsg(err)} — ${cleaned ? `element(s) ${what} created then moved to the board's trash (restorable)` : `element(s) ${what} left on the board (could not move to trash)`}.`,
      );
    }
  }

  // ---------------------------------------------------------------- writes

  async addNote(args: { boardId: string; title?: string; body: string; dryRun: boolean }): Promise<WriteResult> {
    const boardId = this.boardIdOf(args.boardId);
    return this.write(args.dryRun, async () => {
      const resp = await this.fetchBoard(boardId, { fresh: true });
      const id = this.ids.nextElementId();
      const doc = markdownToDoc([...(args.title ? [args.title] : []), args.body].join('\n'), () => this.ids.blockKey());
      const create = buildElementCreate(await this.ctx(), {
        id,
        elementType: 'CARD',
        boardId,
        position: nextCanvasPosition(resp, boardId),
        content: { textContent: doc },
      });
      if (args.dryRun) return { dryRun: true, elementId: id, boardId, actions: [create] };
      await this.socket.withConnection(create.user._id, (emit) => emit(create));
      this.boardCache.delete(boardId);
      const expected = normalizeText(docToText(doc));
      const element = await this.confirmOne(id, (el) =>
        el.elementType !== 'CARD' ? `type ${el.elementType}` : normalizeText(docToText(el.content.textContent)) !== expected ? 'different text' : undefined,
      );
      return { dryRun: false, elementId: id, boardId, actionsSent: 1, element };
    });
  }

  /**
   * Replaces (or appends to) the text of an existing note: ELEMENT_UPDATE of `textContent`, with the version read
   * (`meta.modifiedVersionId`) and a new version, like the web client (fixture ws-07).
   */
  async editNote(args: { boardId: string; elementId: string; title?: string; body: string; mode: 'replace' | 'append'; dryRun: boolean }): Promise<WriteResult> {
    const boardId = this.boardIdOf(args.boardId);
    return this.write(args.dryRun, async () => {
      const resp = await this.fetchBoard(boardId, { fresh: true });
      const el = this.cardOf(resp, boardId, args.elementId);
      if (el.elementType !== 'CARD') throw new MilanoteError(`${args.elementId} is not a note (type ${el.elementType}).`);
      const added = markdownToDoc([...(args.title ? [args.title] : []), args.body].join('\n'), () => this.ids.blockKey());
      const current = rec(el.content.textContent) as unknown as PmNode;
      const doc: PmNode =
        args.mode === 'append' && Array.isArray(current.content)
          ? { type: 'doc', content: [...current.content, ...(added.content ?? [])] }
          : added;
      const ctx = await this.ctx();
      const modifiedVersionId = str(rec(el.meta).versionId);
      const update = buildElementUpdate(ctx, {
        id: el.id,
        elementType: 'CARD',
        boardId,
        changes: { textContent: doc },
        meta: { ...(modifiedVersionId ? { modifiedVersionId } : {}), versionId: this.ids.nextVersionId() },
      });
      if (args.dryRun) return { dryRun: true, elementId: el.id, boardId, actions: [update] };
      await this.socket.withConnection(ctx.userId, (emit) => emit(update));
      this.boardCache.delete(boardId);
      const expected = normalizeText(docToText(doc));
      const element = await this.confirmOne(el.id, (e) => (normalizeText(docToText(e.content.textContent)) !== expected ? 'different text' : undefined));
      return { dryRun: false, elementId: el.id, boardId, actionsSent: 1, element };
    });
  }

  async addLink(args: { boardId: string; url: string; title?: string; dryRun: boolean }): Promise<WriteResult> {
    const boardId = this.boardIdOf(args.boardId);
    const url = new URL(args.url).toString(); // rejects an invalid URL before any write
    return this.write(args.dryRun, async () => {
      const resp = await this.fetchBoard(boardId, { fresh: true });
      const id = this.ids.nextElementId();
      const ctx = await this.ctx();
      const create = buildElementCreate(ctx, {
        id,
        elementType: 'LINK',
        boardId,
        position: nextCanvasPosition(resp, boardId),
        content: { url: null },
      });
      const setType = (changes: Record<string, unknown>) => buildElementSetType(ctx, { id, elementType: 'LINK', boardId, changes });

      if (args.dryRun) {
        const preview = setType({ link: { url, title: args.title ?? '<title fetched by /media-service/api/link>' }, mediaType: 'NO_MEDIA' });
        return { dryRun: true, elementId: id, boardId, actions: [create, preview] };
      }

      await this.socket.withConnection(ctx.userId, async (emit) => {
        await emit(create);
        await this.afterCreate(emit, ctx, boardId, [{ id, elementType: 'LINK', location: create.location }], async () => {
          await emit(setType(await this.unfurl(url, id, args.title)));
        });
      });
      this.boardCache.delete(boardId);
      const element = await this.confirmOne(id, (el) => {
        const link = rec(el.content.link);
        return str(link.url) ?? str(el.content.url) ? undefined : 'link card without URL';
      });
      return { dryRun: false, elementId: id, boardId, actionsSent: 2, element };
    });
  }

  /**
   * Image: ELEMENT_CREATE (image:null) → presign → PUT S3 → ELEMENT_UPDATE (image + file) → read-back.
   * Sequence observed in the web client (docs/endpoints.md §4, fixtures ws-08, http-presign-*, ws-09).
   * A failure after the creation moves the empty card to the board's trash (restorable) and says so in the error.
   */
  async addImage(args: { boardId: string; filePath: string; caption?: string; width?: number; dryRun: boolean }): Promise<WriteResult> {
    const boardId = this.boardIdOf(args.boardId);
    this.assertWritable(args.dryRun);
    const filePath = path.resolve(args.filePath);
    const stat = await fs.stat(filePath).catch(() => undefined);
    if (!stat?.isFile()) throw new MilanoteError(`Image file not found: ${filePath}`);
    if (stat.size > MAX_IMAGE_BYTES) throw new MilanoteError(`Image too large (${stat.size} bytes, max ${MAX_IMAGE_BYTES}).`);
    const bytes = await fs.readFile(filePath);
    let info: ReturnType<typeof readImageInfo>;
    try {
      info = readImageInfo(bytes);
    } catch (err) {
      throw new MilanoteError(errMsg(err));
    }
    const filename = sanitizeFilename(path.basename(filePath), info.ext);

    return this.write(args.dryRun, async () => {
      const resp = await this.fetchBoard(boardId, { fresh: true });
      const id = this.ids.nextElementId();
      const ctx = await this.ctx();
      const create = buildElementCreate(ctx, {
        id,
        elementType: 'IMAGE',
        boardId,
        position: nextCanvasPosition(resp, boardId),
        content: { image: null },
      });
      const presignBody = { filename, contentType: info.mime, elementId: id, fileType: 'image', imageType: 'ELEMENT', fileSize: stat.size };
      const update = (original: string) =>
        buildElementUpdate(ctx, {
          id,
          elementType: 'IMAGE',
          boardId,
          changes: {
            image: { width: info.width, height: info.height, original, transparent: info.transparent },
            // Card width in grid units (10 px); 34 = width of a standard note (captures).
            width: args.width ?? DEFAULT_CARD_WIDTH,
            file: { type: 'IMAGE', ext: info.ext, mime: info.mime, filename, size: stat.size, lastModified: Math.floor(stat.mtimeMs) },
            ...(args.caption ? { caption: textToDoc(args.caption.split(/\r?\n/), () => this.ids.blockKey()), showCaption: true } : {}),
          },
        });

      if (args.dryRun) {
        const presign = { type: 'REST', request: 'POST /api/elements/attachments/presign', body: presignBody };
        return { dryRun: true, elementId: id, boardId, actions: [create, presign, update('<URL returned by presign>')] };
      }

      await this.socket.withConnection(ctx.userId, async (emit) => {
        await emit(create);
        await this.afterCreate(emit, ctx, boardId, [{ id, elementType: 'IMAGE', location: create.location }], async () => {
          let original: string;
          try {
            const presigned = PresignResponseSchema.parse(await this.rest.post<unknown>('elements/attachments/presign', presignBody));
            await this.rest.putSigned(presigned.presignedUrl, bytes, info.mime);
            // The file is served by Milanote under /media + S3 path (observed: ws-09 against http-presign-response).
            original = `${this.settings.baseUrl}/media${new URL(presigned.presignedUrl).pathname}`;
          } catch (err) {
            throw new MilanoteError(`Image upload failed: ${errMsg(err)}`);
          }
          await emit(update(original));
        });
      });
      this.boardCache.delete(boardId);
      const element = await this.confirmOne(id, (el) => (str(rec(el.content.image).original) ? undefined : 'image without file'));
      return { dryRun: false, elementId: id, boardId, actionsSent: 2, element };
    });
  }

  /** Sub-board: ELEMENT_CREATE (empty content, default palette) then ELEMENT_UPDATE of the title (ws-02, ws-03). */
  async createBoard(args: { parentBoardId: string; title: string; color?: string; dryRun: boolean }): Promise<WriteResult> {
    const parentId = this.boardIdOf(args.parentBoardId);
    return this.write(args.dryRun, async () => {
      const resp = await this.fetchBoard(parentId, { fresh: true });
      const id = this.ids.nextElementId();
      const ctx = await this.ctx();
      const create = buildElementCreate(ctx, {
        id,
        elementType: 'BOARD',
        boardId: parentId,
        position: nextCanvasPosition(resp, parentId),
        content: { title: null, icon: null, color: null, secondaryColor: null, defaultColorPalette: DEFAULT_BOARD_PALETTE },
      });
      const update = buildElementUpdate(ctx, {
        id,
        elementType: 'BOARD',
        boardId: parentId,
        extraChannels: [id],
        changes: { title: args.title, ...(args.color ? { color: args.color, secondaryColor: null } : {}) },
      });
      if (args.dryRun) return { dryRun: true, elementId: id, boardId: parentId, actions: [create, update] };
      await this.socket.withConnection(ctx.userId, async (emit) => {
        await emit(create);
        await this.afterCreate(emit, ctx, parentId, [{ id, elementType: 'BOARD', location: create.location }], () => emit(update));
      });
      this.boardCache.delete(parentId);
      const element = await this.confirmOne(id, (el) => (str(el.content.title) === args.title ? undefined : 'different title'));
      return { dryRun: false, elementId: id, boardId: parentId, actionsSent: 2, element };
    });
  }

  /**
   * Task list: TASK_LIST on the canvas, then one TASK per entry, child of the list in the INBOX section with
   * position {index, score: index × 65536} (shape taken from existing lists, validated by the smoke test).
   */
  async addTaskList(args: { boardId: string; title?: string; tasks: string[]; dryRun: boolean }): Promise<WriteResult> {
    const boardId = this.boardIdOf(args.boardId);
    return this.write(args.dryRun, async () => {
      const resp = await this.fetchBoard(boardId, { fresh: true });
      const listId = this.ids.nextElementId();
      const ctx = await this.ctx();
      const createList = buildElementCreate(ctx, {
        id: listId,
        elementType: 'TASK_LIST',
        boardId,
        position: nextCanvasPosition(resp, boardId),
        content: { title: args.title ?? null, showTitle: Boolean(args.title) },
      });
      const taskIds = args.tasks.map(() => this.ids.nextElementId());
      const createTasks = args.tasks.map((text, index) =>
        buildElementCreate(ctx, {
          id: taskIds[index]!,
          elementType: 'TASK',
          boardId,
          parentId: listId,
          section: 'INBOX',
          position: { index, score: index * 65536 },
          content: { textContent: textToDoc([text], () => this.ids.blockKey()) },
        }),
      );
      const actions = [createList, ...createTasks];
      if (args.dryRun) return { dryRun: true, elementId: listId, boardId, actions, taskIds };
      await this.socket.withConnection(ctx.userId, async (emit) => {
        await emit(createList);
        await this.afterCreate(emit, ctx, boardId, [{ id: listId, elementType: 'TASK_LIST', location: createList.location }], async () => {
          for (const a of createTasks) await emit(a);
        });
      });
      this.boardCache.delete(boardId);
      const found = await this.confirm(`list ${listId}`, [listId, ...taskIds], (el, id) =>
        !el ? 'not found' : id === listId ? (el.elementType === 'TASK_LIST' ? undefined : `type ${el.elementType}`) : el.elementType === 'TASK' ? undefined : `type ${el.elementType}`,
      );
      return { dryRun: false, elementId: listId, boardId, actionsSent: actions.length, element: summarizeElement(found.get(listId)!), taskIds };
    });
  }

  /**
   * Checks or unchecks tasks: ELEMENT_UPDATE of `isComplete`. Shape not captured but checked on 2026-11-16 in
   * the web client (box checked, text greyed out); `completed` is accepted by the server with no visible effect, hence this choice.
   */
  async setTasksDone(args: { boardId: string; taskIds: string[]; done: boolean; dryRun: boolean }): Promise<{
    dryRun: boolean;
    boardId: string;
    actions?: object[];
    actionsSent?: number;
    tasks: { id: string; done: boolean }[];
  }> {
    const boardId = this.boardIdOf(args.boardId);
    return this.write(args.dryRun, async () => {
      const resp = await this.fetchBoard(boardId, { fresh: true });
      const owners = this.containersOf(resp, boardId);
      for (const id of args.taskIds) {
        const el = resp.elements[id];
        const list = el?.location?.parentId ? resp.elements[el.location.parentId] : undefined;
        if (!el || el.elementType !== 'TASK' || !list || list.elementType !== 'TASK_LIST' || !owners.has(list.location?.parentId ?? '')) {
          throw new MilanoteError(`${id} is not a task of a list on board ${boardId}.`);
        }
      }
      const ctx = await this.ctx();
      const actions = args.taskIds.map((id) =>
        buildElementUpdate(ctx, { id, elementType: 'TASK', boardId, changes: { isComplete: args.done } }),
      );
      if (args.dryRun) return { dryRun: true, boardId, actions, tasks: args.taskIds.map((id) => ({ id, done: isTaskDone(resp.elements[id]!) })) };
      await this.socket.withConnection(ctx.userId, async (emit) => {
        for (const a of actions) await emit(a);
      });
      this.boardCache.delete(boardId);
      const found = await this.confirm(`${args.taskIds.length} task(s)`, args.taskIds, (el) =>
        !el ? 'not found' : isTaskDone(el) === args.done ? undefined : `still ${args.done ? 'unchecked' : 'checked'}`,
      );
      return { dryRun: false, boardId, actionsSent: actions.length, tasks: args.taskIds.map((id) => ({ id, done: isTaskDone(found.get(id)!) })) };
    });
  }

  /**
   * Board trash (the web client's "Del" gesture, captured on 2026-10-09). The elements must be direct children
   * of the board or of one of its columns. Confirmation: read-back, `TRASH` section expected (or element missing).
   */
  async trashElements(args: { boardId: string; elementIds: string[]; dryRun: boolean }): Promise<{
    dryRun: boolean;
    boardId: string;
    actions?: object[];
    actionsSent?: number;
    trashed: string[];
  }> {
    const boardId = this.boardIdOf(args.boardId);
    return this.write(args.dryRun, async () => {
      const resp = await this.fetchBoard(boardId, { fresh: true });
      const moves = args.elementIds.map((id) => {
        const el = this.cardOf(resp, boardId, id);
        return { id, elementType: el.elementType, location: el.location ?? {} };
      });
      const ctx = await this.ctx();
      const action = buildElementTrash(ctx, { boardId, moves });
      if (args.dryRun) return { dryRun: true, boardId, actions: [action], trashed: [] };
      await this.socket.withConnection(ctx.userId, (emit) => emit(action));
      this.boardCache.delete(boardId);
      await this.confirm(`${args.elementIds.length} element(s) to move to the trash`, args.elementIds, (el) =>
        !el || el.location?.section === 'TRASH' || el.location?.parentId === `${boardId}-trash` ? undefined : 'still on the board',
      );
      return { dryRun: false, boardId, actionsSent: 1, trashed: args.elementIds };
    });
  }

  /**
   * Trash of a board: `GET users/me/trash?other-users=false` (call made by the Trash panel, captured on 2026-11-16)
   * returns the trash of the whole account, most recent first, in pages; only the elements whose parent is
   * `<boardId>-trash` are kept. The next page was not captured: only the 1st page is read (`hasMore` says so).
   */
  async listTrash(args: { boardId: string; limit: number }): Promise<{
    boardId: string;
    items: (ElementSummary & { trashedAt?: string; restoreTo?: string })[];
    accountTrashScanned: number;
    hasMore: boolean;
  }> {
    const boardId = this.boardIdOf(args.boardId);
    const { all, hasMore } = await this.accountTrash();
    const trashId = `${boardId}-trash`;
    const items = all
      .filter((el) => el.location?.parentId === trashId)
      .map((el) => {
        const pos = rec(el.location?.position);
        const restore = rec(pos.restoreLocation);
        const added = typeof pos.addedDate === 'number' ? new Date(pos.addedDate).toISOString() : undefined;
        return { ...summarizeElement(el), trashedAt: added, restoreTo: str(restore.parentId) };
      })
      .sort((a, b) => (b.trashedAt ?? '').localeCompare(a.trashedAt ?? ''))
      .slice(0, args.limit);
    return { boardId, items, accountTrashScanned: all.length, hasMore };
  }

  /** 1st page of the account trash. An element in the trash cannot be read by `GET elements` (404 BOARD_DELETED). */
  private async accountTrash(): Promise<{ all: Element[]; hasMore: boolean }> {
    this.session();
    const raw = rec(await this.rest.get<unknown>('users/me/trash', { 'other-users': false }));
    const resp = ElementsResponseSchema.parse({ elements: raw.elements ?? {} });
    return { all: Object.values(resp.elements), hasMore: raw.hasMore === true };
  }

  /**
   * Restores elements from a board's trash to their original location (`restoreLocation`), or onto the canvas
   * if that parent no longer exists. `ELEMENT_MOVE_MULTI` "DROP" from `<boardId>-trash` (ws-11).
   */
  async restoreElements(args: { boardId: string; elementIds: string[]; dryRun: boolean }): Promise<{
    dryRun: boolean;
    boardId: string;
    actions?: object[];
    actionsSent?: number;
    restored: { id: string; parentId?: string; section?: string }[];
  }> {
    const boardId = this.boardIdOf(args.boardId);
    const trashId = `${boardId}-trash`;
    return this.write(args.dryRun, async () => {
      const board = await this.fetchBoard(boardId, { fresh: true });
      const containers = this.containersOf(board, boardId);
      const trash = await this.accountTrash();
      const inTrash = new Map(trash.all.map((e) => [e.id, e]));
      let canvas = nextCanvasPosition(board, boardId);
      const moves = args.elementIds.map((id) => {
        if (!isElementId(id)) throw new MilanoteError(`Invalid id: ${id}`);
        const el = inTrash.get(id);
        if (!el || el.location?.parentId !== trashId) {
          throw new MilanoteError(
            `${id} is not in the trash of board ${boardId}` +
              (trash.hasMore ? ' (or too old: only the 1st page of the account trash is read; restore it in the web client).' : '.'),
          );
        }
        const restore = rec(rec(el.location.position).restoreLocation) as ElementLocation;
        let to: ElementLocation;
        if (restore.parentId && containers.has(restore.parentId) && restore.section && restore.position) {
          to = { parentId: restore.parentId, section: restore.section, position: restore.position };
        } else {
          to = { parentId: boardId, section: 'CANVAS', position: canvas };
          canvas = { ...canvas, y: canvas.y + 30, score: canvas.score + 65536 };
        }
        return { id, elementType: el.elementType, from: el.location as ElementLocation, to };
      });
      const ctx = await this.ctx();
      const action = buildElementMove(ctx, { sourceBoardId: trashId, destinationBoardId: boardId, moves });
      const restored = moves.map((m) => ({ id: m.id, parentId: m.to.parentId, section: m.to.section }));
      if (args.dryRun) return { dryRun: true, boardId, actions: [action], restored };
      await this.socket.withConnection(ctx.userId, (emit) => emit(action));
      this.boardCache.delete(boardId);
      const want = new Map(moves.map((m) => [m.id, m.to]));
      await this.confirm(`${moves.length} element(s) to restore`, args.elementIds, (el, id) =>
        !el ? 'not found' : el.location?.parentId === want.get(id)!.parentId && el.location?.section === want.get(id)!.section ? undefined : 'still in the trash',
      );
      return { dryRun: false, boardId, actionsSent: 1, restored };
    });
  }

  /**
   * Moves elements of a board: into a column (end of the column), to another board ("Unsorted" section of the
   * target board, like a drag and drop onto the board) or out of a column onto the canvas. `ELEMENT_MOVE_MULTI`
   * "DROP" (ws-13, ws-14).
   */
  async moveElements(args: { boardId: string; elementIds: string[]; targetBoardId?: string; columnId?: string; dryRun: boolean }): Promise<{
    dryRun: boolean;
    boardId: string;
    targetBoardId: string;
    actions?: object[];
    actionsSent?: number;
    moved: { id: string; parentId?: string; section?: string }[];
  }> {
    const boardId = this.boardIdOf(args.boardId);
    const targetId = args.targetBoardId ? this.boardIdOf(args.targetBoardId) : boardId;
    return this.write(args.dryRun, async () => {
      const source = await this.fetchBoard(boardId, { fresh: true });
      const target = targetId === boardId ? source : await this.fetchBoard(targetId, { fresh: true });
      const cards = args.elementIds.map((id) => {
        if (id === targetId) throw new MilanoteError(`Refused: ${id} is the destination board.`);
        return this.cardOf(source, boardId, id);
      });

      let parentId: string;
      let section: 'CANVAS' | 'INBOX';
      if (args.columnId) {
        const col = target.elements[args.columnId];
        if (!col || col.elementType !== 'COLUMN' || col.location?.parentId !== targetId || col.location?.section === 'TRASH') {
          throw new MilanoteError(`${args.columnId} is not a column of board ${targetId}.`);
        }
        [parentId, section] = [col.id, 'INBOX'];
      } else if (targetId !== boardId) {
        [parentId, section] = [targetId, 'INBOX'];
      } else {
        [parentId, section] = [boardId, 'CANVAS'];
        if (cards.every((c) => c.location?.parentId === boardId)) throw new MilanoteError('Nothing to do: these elements are already on the canvas. Specify column_id or target_board_id.');
      }

      // Positions: end of the list (column, "Unsorted") or below the lowest element (canvas).
      const siblings = Object.values(target.elements).filter((e) => e.location?.parentId === parentId && e.location?.section === section && !args.elementIds.includes(e.id));
      const maxScore = Math.max(-65536, ...siblings.map((e) => e.location?.position?.score ?? 0));
      let canvas = nextCanvasPosition(target, targetId);
      const moves = cards.map((el, i) => {
        let position: Record<string, unknown>;
        if (section === 'INBOX') {
          position = { index: siblings.length + i, score: Math.max(maxScore + 65536 * (i + 1), (siblings.length + i) * 65536) };
        } else {
          position = canvas;
          canvas = { ...canvas, y: canvas.y + 30, score: canvas.score + 65536 };
        }
        return { id: el.id, elementType: el.elementType, from: el.location as ElementLocation, to: { parentId, section, position } };
      });
      const ctx = await this.ctx();
      const action = buildElementMove(ctx, { sourceBoardId: boardId, destinationBoardId: targetId, moves });
      const moved = moves.map((m) => ({ id: m.id, parentId, section }));
      if (args.dryRun) return { dryRun: true, boardId, targetBoardId: targetId, actions: [action], moved };
      await this.socket.withConnection(ctx.userId, (emit) => emit(action));
      this.boardCache.delete(boardId);
      this.boardCache.delete(targetId);
      await this.confirm(`${moves.length} element(s) to move`, args.elementIds, (el) =>
        !el ? 'not found' : el.location?.parentId === parentId && el.location?.section === section ? undefined : 'not at the destination',
      );
      return { dryRun: false, boardId, targetBoardId: targetId, actionsSent: 1, moved };
    });
  }

  /** Column on the canvas: ELEMENT_CREATE (null title, ws-12) then ELEMENT_UPDATE of the title (ws-15). */
  async createColumn(args: { boardId: string; title?: string; dryRun: boolean }): Promise<WriteResult> {
    const boardId = this.boardIdOf(args.boardId);
    return this.write(args.dryRun, async () => {
      const resp = await this.fetchBoard(boardId, { fresh: true });
      const id = this.ids.nextElementId();
      const ctx = await this.ctx();
      const create = buildElementCreate(ctx, { id, elementType: 'COLUMN', boardId, position: nextCanvasPosition(resp, boardId), content: { title: null } });
      const update = args.title ? buildElementUpdate(ctx, { id, elementType: 'COLUMN', boardId, changes: { title: args.title } }) : undefined;
      const actions = update ? [create, update] : [create];
      if (args.dryRun) return { dryRun: true, elementId: id, boardId, actions };
      await this.socket.withConnection(ctx.userId, async (emit) => {
        await emit(create);
        if (update) await this.afterCreate(emit, ctx, boardId, [{ id, elementType: 'COLUMN', location: create.location }], () => emit(update));
      });
      this.boardCache.delete(boardId);
      const element = await this.confirmOne(id, (el) =>
        el.elementType !== 'COLUMN' ? `type ${el.elementType}` : args.title && str(el.content.title) !== args.title ? 'different title' : undefined,
      );
      return { dryRun: false, elementId: id, boardId, actionsSent: actions.length, element };
    });
  }

  // ---------------------------------------------------------------- helpers

  /** The board and its columns: the direct containers of the board's elements. */
  private containersOf(resp: ElementsResponse, boardId: string): Set<string> {
    return new Set([
      boardId,
      ...Object.values(resp.elements)
        .filter((e) => e.elementType === 'COLUMN' && e.location?.parentId === boardId)
        .map((e) => e.id),
    ]);
  }

  /** Element (not in the trash) placed on the board or in one of its columns; explicit error otherwise. */
  private cardOf(resp: ElementsResponse, boardId: string, id: string): Element {
    if (!isElementId(id)) throw new MilanoteError(`Invalid id: ${id}`);
    if (id === boardId) throw new MilanoteError(`Refused: ${id} is the board itself.`);
    const el = resp.elements[id];
    const parent = el?.location?.parentId;
    if (!el || !parent || !this.containersOf(resp, boardId).has(parent)) {
      throw new MilanoteError(`${id} is not an element of board ${boardId} (or is already in the trash).`);
    }
    if (el.location?.section === 'TRASH') throw new MilanoteError(`${id} is already in the trash.`);
    return el;
  }

  /** Milanote's link preview; on failure, a minimal link card (url + title). */
  private async unfurl(url: string, elementId: string, title?: string): Promise<Record<string, unknown>> {
    try {
      const raw = await this.rest.post<unknown>('/media-service/api/link', {
        url,
        elementId,
        environmentFolder: 'p',
        userId: (await this.whoami()).userId,
        locale: this.settings.locale,
      });
      const u = LinkUnfurlSchema.parse(raw);
      const { description, ...rest } = u;
      delete (rest as Record<string, unknown>).elementType;
      return {
        ...rest,
        link: { ...(u.link ?? { url }), ...(title ? { title } : {}) },
        ...(description ? { caption: textToDoc([description], () => this.ids.blockKey()), showCaption: true } : {}),
      };
    } catch (err) {
      if (err instanceof MilanoteAuthError) throw err;
      return { link: { url, title: title ?? url }, mediaType: 'NO_MEDIA' };
    }
  }
}

/** Safe file name for S3 and display: ASCII, extension consistent with the content. */
function sanitizeFilename(name: string, ext: string): string {
  const base =
    name.replace(/\.[^.]*$/, '').normalize('NFKD').replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'image';
  return `${base}.${ext}`;
}

/** `fr-fr` (environment variable) → `fr-FR` (form sent by the web client to search). */
function toBcp47(locale: string): string {
  const [lang, region] = locale.split(/[-_]/);
  return region ? `${lang!.toLowerCase()}-${region.toUpperCase()}` : locale;
}
