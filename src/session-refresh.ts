import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readSessionFile } from './session-file.js';

/** Refresh when less than 7 days remain; at most one attempt every 10 minutes. */
export const REFRESH_BEFORE_MS = 7 * 24 * 3600_000;
const MIN_INTERVAL_MS = 10 * 60_000;

/** Session script, next to `dist/`: dist/src/session-refresh.js → ../../scripts/session.mjs. */
const SCRIPT = fileURLToPath(new URL('../../scripts/session.mjs', import.meta.url));

export type RefreshState = 'idle' | 'running' | 'done' | 'failed' | 'disabled' | 'unavailable';

/**
 * Runs `scripts/session.mjs --refresh` in the background (headless browser, persistent profile) when the session
 * file is missing, has expired or expires soon. The script never opens a window in this mode and never touches the
 * password: if the profile is no longer signed in, it exits with a failure and the user runs `npm run session` themselves.
 */
export class SessionRefresher {
  private lastAttempt = 0;
  state: RefreshState;

  constructor(
    private readonly enabled: boolean,
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {
    this.state = !enabled ? 'disabled' : fs.existsSync(SCRIPT) ? 'idle' : 'unavailable';
  }

  /** True if the session file must be refreshed now (missing, expired or close to expiry). */
  needed(now = Date.now()): boolean {
    if (this.env.MILANOTE_SESSION_TOKEN?.trim() || this.env.MILANOTE_TOKEN?.trim()) return false; // session provided by the environment
    const s = readSessionFile(this.env);
    if (!s) return true;
    return s.expires !== null && Date.parse(s.expires) - now < REFRESH_BEFORE_MS;
  }

  /** Triggers a refresh if useful; never blocks the current call. */
  maybeRefresh(now = Date.now()): void {
    if (this.state === 'disabled' || this.state === 'unavailable' || this.state === 'running') return;
    if (now - this.lastAttempt < MIN_INTERVAL_MS || !this.needed(now)) return;
    this.lastAttempt = now;
    this.state = 'running';
    try {
      const child = spawn(process.execPath, [SCRIPT, '--refresh'], {
        env: this.env,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.on('exit', (code) => {
        this.state = code === 0 ? 'done' : 'failed';
        console.error(`milanote-mcp: session refresh ${code === 0 ? 'succeeded' : `failed (code ${code}): run "npm run session"`}.`);
      });
      child.on('error', () => {
        this.state = 'failed';
      });
    } catch {
      this.state = 'failed';
    }
  }
}
