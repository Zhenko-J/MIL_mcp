#!/usr/bin/env node
// Opens Milanote in a browser with a persistent profile (outside the repository), waits for a valid session,
// then writes the `__Secure-milanote.session_token` cookie to %USERPROFILE%\.milanote-mcp\session.json
// (not to %LOCALAPPDATA%, which is redirected for processes launched by the Claude app: see src/session-file.ts).
// The password is never read or stored: the user signs in in the window.
//
// Usage: npm run session            → refreshes the file (opens the window only if there is no session)
//         npm run session -- --check → shows the file status without opening anything
//         npm run session -- --login → forces the window to open (account change, invalid session)
//         npm run session -- --refresh → headless only (used by the server); exit code 2 if the profile is no longer signed in
// Variables: MILANOTE_HOME (folder for the profile and the file), MILANOTE_BROWSER (chrome | msedge, default chrome).
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { isExpired, legacySessionDir, readSessionFile, sessionDir, sessionFilePath } from '../dist/src/session-file.js';

const COOKIE = '__Secure-milanote.session_token';
const ORIGIN = 'https://app.milanote.com';
const args = new Set(process.argv.slice(2));
const dir = sessionDir();
const file = sessionFilePath();
const profile = path.join(dir, 'profile');

const describe = (s) =>
  !s ? 'no saved session' : isExpired(s) ? `session expired (${s.expires})` : `session valid until ${s.expires ?? '(session cookie)'}, saved on ${s.savedAt}`;

if (args.has('--check')) {
  console.log(`${file}: ${describe(readSessionFile())}`);
  process.exit(0);
}

// Migration from the legacy folder (%LOCALAPPDATA%\milanote-mcp, redirected by the MSIX Claude app):
// copies the signed-in profile; the legacy folder is never modified or deleted.
const legacyProfile = path.join(legacySessionDir(), 'profile');
if (!process.env.MILANOTE_HOME && !fs.existsSync(profile) && fs.existsSync(legacyProfile)) {
  fs.mkdirSync(dir, { recursive: true });
  fs.cpSync(legacyProfile, profile, { recursive: true, errorOnExist: false, force: false });
  console.error(`Browser profile copied from ${legacyProfile} to ${profile}.`);
}
fs.mkdirSync(profile, { recursive: true });
const channel = process.env.MILANOTE_BROWSER ?? 'chrome';

async function grab(context) {
  const c = (await context.cookies(ORIGIN)).find((x) => x.name === COOKIE);
  return c ? { token: c.value, expires: c.expires > 0 ? new Date(c.expires * 1000).toISOString() : null } : undefined;
}

function save(found) {
  const data = { token: found.token, expires: found.expires, savedAt: new Date().toISOString() };
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  console.log(`Session saved to ${file} (${found.expires ? `expires on ${found.expires}` : 'session cookie'}).`);
}

// 1. Headless: the profile may still have a valid session.
if (!args.has('--login')) {
  const ctx = await chromium.launchPersistentContext(profile, { channel, headless: true });
  try {
    const page = await ctx.newPage();
    await page.goto(ORIGIN, { waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => {});
    await page.waitForTimeout(2_000);
    const found = await grab(ctx);
    if (found && (!found.expires || Date.parse(found.expires) > Date.now())) {
      save(found);
      await ctx.close();
      process.exit(0);
    }
  } finally {
    await ctx.close().catch(() => {});
  }
}

// --refresh (run in the background by the server): never a window; the user signs in again themselves.
if (args.has('--refresh')) {
  console.error('Profile not signed in: run "npm run session" to sign in again.');
  process.exit(2);
}

// 2. With a window: the user signs in themselves.
console.log('Sign in to Milanote in the window that opens; it will close by itself once the session is detected.');
const ctx = await chromium.launchPersistentContext(profile, { channel, headless: false, viewport: null });
const page = ctx.pages()[0] ?? (await ctx.newPage());
await page.goto(`${ORIGIN}/login`, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => {});
const deadline = Date.now() + 10 * 60_000;
let found;
while (Date.now() < deadline) {
  await page.waitForTimeout(1_500);
  if (page.isClosed()) break;
  const c = await grab(ctx);
  if (c && !page.url().includes('/login')) {
    found = c;
    break;
  }
}
if (!found) {
  console.error('Session not detected (window closed or 10-minute timeout exceeded). Run again: npm run session -- --login');
  await ctx.close().catch(() => {});
  process.exit(1);
}
save(found);
await ctx.close();
