import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Session file shared between `scripts/session.mjs` (which writes it) and the server (which reads it):
 * `%USERPROFILE%\.milanote-mcp\session.json`, outside the repository. Content: { token, expires, savedAt }.
 *
 * Why not `%LOCALAPPDATA%` (location up to v0.9.0): the Claude app for Windows is an MSIX package,
 * and the processes it launches (including this MCP server) see `AppData\Local` through a private copy
 * (`AppData\Local\Packages\Claude_…\LocalCache\Local`). The file written by `npm run session` from a regular
 * terminal was therefore not the one the server read (seen on 2026-11-16: private copy expired on 2026-11-10,
 * real file valid until 2026-12-18). The user folder is not redirected.
 */
export interface SessionFile {
  token: string;
  /** Cookie expiry (ISO 8601), or null for a session cookie. */
  expires: string | null;
  savedAt: string;
}

export function sessionDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.MILANOTE_HOME ?? path.join(env.USERPROFILE ?? os.homedir(), '.milanote-mcp');
}

/** Legacy folder (v0.8–v0.9), subject to MSIX redirection: read only as a fallback, never written. */
export function legacySessionDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'milanote-mcp');
}

export function sessionFilePath(env: NodeJS.ProcessEnv = process.env): string {
  return env.MILANOTE_SESSION_FILE ?? path.join(sessionDir(env), 'session.json');
}

function readFile(file: string): SessionFile | undefined {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<SessionFile>;
    if (typeof raw.token !== 'string' || !raw.token) return undefined;
    return { token: raw.token, expires: typeof raw.expires === 'string' ? raw.expires : null, savedAt: raw.savedAt ?? '' };
  } catch {
    return undefined;
  }
}

/**
 * Reads the session file; `undefined` if it is missing or unreadable. An expired cookie is returned too (the
 * server reports it). With no file at the new location, the legacy one is read as a fallback.
 */
export function readSessionFile(env: NodeJS.ProcessEnv = process.env): SessionFile | undefined {
  const current = readFile(sessionFilePath(env));
  if (current || env.MILANOTE_SESSION_FILE || env.MILANOTE_HOME) return current;
  return readFile(path.join(legacySessionDir(env), 'session.json'));
}

export function isExpired(s: SessionFile, now = Date.now()): boolean {
  return s.expires !== null && Date.parse(s.expires) <= now;
}
