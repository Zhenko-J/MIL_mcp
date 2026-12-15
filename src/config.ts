import fs from 'node:fs';
import { MilanoteConfigError } from './client/errors.js';
import { isExpired, readSessionFile, sessionFilePath } from './session-file.js';

/**
 * Two authentication modes (docs/endpoints.md §2):
 * - `session`: HttpOnly cookie `__Secure-milanote.session_token` (Better Auth, observed on 2026-10-09). The server then
 *   only reads userId and rootBoardId by calling `GET users/me`.
 * - `jwt`: legacy cookie `mn-token` / `localStorage.token` (JWT with `_id` and `rootBoardId` claims), still accepted.
 */
export type Auth = { kind: 'session'; token: string } | { kind: 'jwt'; token: string };

/** Server settings, independent of the session: read once at startup, never a session error here. */
export interface Settings {
  baseUrl: string;
  enableWrite: boolean;
  cacheTtlMs: number;
  requestTimeoutMs: number;
  locale: string;
  /** Automatic refresh of the session file (headless browser); can be disabled. */
  autoRefresh: boolean;
}

/** Resolved session: where it comes from and when it expires. The token never leaves the process. */
export interface ResolvedAuth {
  auth: Auth;
  source: 'env-session' | 'env-jwt' | 'file';
  /** Known in advance only in `jwt` mode; otherwise resolved via `users/me`. */
  userId?: string;
  rootBoardId?: string;
  /** Cookie expiry (session file only); null = session cookie without a date. */
  expires?: string | null;
  file?: string;
}

/** Legacy shape (settings + resolved session), kept for tests and scripts. */
export type Config = Settings & ResolvedAuth;

interface JwtClaims {
  _id?: unknown;
  rootBoardId?: unknown;
}

/** Decodes the JWT payload without verifying it (signature checked server-side only). */
export function decodeJwtClaims(token: string): JwtClaims {
  const part = token.split('.')[1];
  if (!part) throw new MilanoteConfigError('MILANOTE_TOKEN does not look like a JWT (three segments expected).');
  try {
    return JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as JwtClaims;
  } catch {
    throw new MilanoteConfigError('MILANOTE_TOKEN: unreadable JWT payload.');
  }
}

/** Cookie header sent to the REST API and the socket. Never log it. */
export function cookieHeader(auth: Auth): string {
  return auth.kind === 'session' ? `__Secure-milanote.session_token=${auth.token}` : `mn-token=${auth.token}`;
}

/** REST authentication headers: cookie in both modes, plus `Authorization: Bearer` for a JWT. */
export function authHeaders(auth: Auth): Record<string, string> {
  return auth.kind === 'jwt' ? { authorization: `Bearer ${auth.token}`, cookie: cookieHeader(auth) } : { cookie: cookieHeader(auth) };
}

/**
 * The session cookie is sent to `baseUrl`: only an HTTPS milanote.com origin is accepted, so that a misconfigured
 * variable cannot send it elsewhere.
 */
export function checkBaseUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new MilanoteConfigError(`Invalid MILANOTE_BASE_URL: ${raw}`);
  }
  const host = u.hostname.toLowerCase();
  if (u.protocol !== 'https:' || !(host === 'milanote.com' || host.endsWith('.milanote.com'))) {
    throw new MilanoteConfigError(`MILANOTE_BASE_URL refused (${u.origin}): only an https://…milanote.com origin is accepted.`);
  }
  return u.origin;
}

function positiveNumber(name: string, raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) throw new MilanoteConfigError(`${name} must be a positive number (received: ${raw}).`);
  return n;
}

export function loadSettings(env: NodeJS.ProcessEnv = process.env): Settings {
  return {
    baseUrl: checkBaseUrl(env.MILANOTE_BASE_URL ?? 'https://app.milanote.com'),
    enableWrite: env.MILANOTE_ENABLE_WRITE === '1',
    cacheTtlMs: positiveNumber('MILANOTE_CACHE_TTL_MS', env.MILANOTE_CACHE_TTL_MS, 60_000),
    requestTimeoutMs: positiveNumber('MILANOTE_TIMEOUT_MS', env.MILANOTE_TIMEOUT_MS, 15_000) || 15_000,
    locale: env.MILANOTE_LOCALE ?? 'fr-fr',
    autoRefresh: env.MILANOTE_AUTO_REFRESH !== '0',
  };
}

/** Shared error message when no session is usable. */
export function noSessionMessage(env: NodeJS.ProcessEnv = process.env, expired?: string | null): string {
  return expired !== undefined
    ? `Milanote session expired (${expired}) in ${sessionFilePath(env)}: run "npm run session" in the server folder to renew it (no need to restart Claude).`
    : `No Milanote session (file ${sessionFilePath(env)} missing or unreadable): run "npm run session" in the server ` +
        'folder and sign in in the window (no need to restart Claude), or set MILANOTE_SESSION_TOKEN. See README.';
}

/** Resolves the session from the environment, then from the session file. Throws a readable error otherwise. */
export function resolveAuth(env: NodeJS.ProcessEnv = process.env): ResolvedAuth {
  const session = env.MILANOTE_SESSION_TOKEN?.trim();
  const jwt = env.MILANOTE_TOKEN?.trim();
  if (session) {
    if (/[\s;]/.test(session)) throw new MilanoteConfigError('MILANOTE_SESSION_TOKEN: invalid value (space or semicolon).');
    return { auth: { kind: 'session', token: session }, source: 'env-session' };
  }
  if (!jwt) {
    // File written by `npm run session` (scripts/session.mjs).
    const file = sessionFilePath(env);
    const saved = readSessionFile(env);
    if (saved && !isExpired(saved)) {
      if (/[\s;]/.test(saved.token)) throw new MilanoteConfigError(`Session file ${file}: invalid token, run "npm run session -- --login" again.`);
      return { auth: { kind: 'session', token: saved.token }, source: 'file', expires: saved.expires, file };
    }
    throw new MilanoteConfigError(noSessionMessage(env, saved ? saved.expires : undefined));
  }
  const claims = decodeJwtClaims(jwt);
  if (typeof claims._id !== 'string' || typeof claims.rootBoardId !== 'string') {
    throw new MilanoteConfigError('MILANOTE_TOKEN: `_id` or `rootBoardId` claims missing.');
  }
  return { auth: { kind: 'jwt', token: jwt }, source: 'env-jwt', userId: claims._id, rootBoardId: claims.rootBoardId };
}

/** Settings + session, failing immediately if the session is missing (tests, scripts). The server uses AuthProvider. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return { ...loadSettings(env), ...resolveAuth(env) };
}

/** Provides the session on each call, without restart. Minimal interface so it can be faked in tests. */
export interface AuthSource {
  current(): ResolvedAuth;
  /** Forgets the cached session (after an HTTP 401/403 refusal): the next call rereads the file. */
  invalidate(): void;
}

/**
 * Lazy session: the server starts even without a session, and rereads the session file as soon as it changes
 * (`npm run session` run while Claude is running). Session errors surface, readable, at tool call time.
 */
export class AuthProvider implements AuthSource {
  private cached?: { resolved: ResolvedAuth; mtimeMs: number };

  constructor(private readonly env: NodeJS.ProcessEnv = process.env) {}

  private fileMtime(): number {
    try {
      return fs.statSync(sessionFilePath(this.env)).mtimeMs;
    } catch {
      return -1;
    }
  }

  current(): ResolvedAuth {
    const mtimeMs = this.fileMtime();
    const c = this.cached;
    if (c && c.mtimeMs === mtimeMs && !(c.resolved.source === 'file' && c.resolved.expires && Date.parse(c.resolved.expires) <= Date.now())) {
      return c.resolved;
    }
    this.cached = undefined;
    const resolved = resolveAuth(this.env);
    this.cached = { resolved, mtimeMs };
    return resolved;
  }

  invalidate(): void {
    this.cached = undefined;
  }
}

/** Fixed source (tests). */
export class StaticAuth implements AuthSource {
  constructor(private readonly resolved: ResolvedAuth) {}
  current(): ResolvedAuth {
    return this.resolved;
  }
  invalidate(): void {}
}
