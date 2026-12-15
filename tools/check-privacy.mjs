#!/usr/bin/env node
// Pre-publication check: no secret or personal data in the files tracked by git.
//
// 1. Generic patterns (always checked): real email addresses, AWS keys, signed S3 URLs, JWT tokens,
//    session cookies, real Milanote element ids (except the `1Xe000TEST…` test ids).
// 2. Private terms (names, company, projects…): list read OUTSIDE the repository, one entry per line, from
//    `~/.milanote-mcp/private-terms.txt` (or the file named by MILANOTE_PRIVATE_TERMS).
//    A `=WORD` line is matched as a whole word, case-sensitive; otherwise the search is case-insensitive.
//    Empty lines and lines starting with `#` are ignored.
//
// Usage: node tools/check-privacy.mjs   (exit code 1 if anything is found; used by the pre-push hook)
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const termsFile = process.env.MILANOTE_PRIVATE_TERMS ?? path.join(process.env.USERPROFILE ?? os.homedir(), '.milanote-mcp', 'private-terms.txt');
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const rules = [
  { name: 'email address', re: /[A-Za-z0-9._%+-]+@(?!users\.noreply\.github\.com)(?!example\.(?:com|org))[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g },
  { name: 'AWS key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { name: 'signed S3 URL', re: /X-Amz-(?:Signature|Credential)=/g },
  { name: 'JWT token', re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g },
  { name: 'session cookie', re: /session_token=[A-Za-z0-9._-]{20,}/g },
  { name: 'real Milanote id', re: /\b1X[0-9A-Za-z]{12}\b/g, allow: (m) => m.startsWith('1Xe000TEST') || ['1XeP40TeStCld8', '1XeP7jTeStC20b'].includes(m) },
];

let termsCount = 0;
if (fs.existsSync(termsFile)) {
  for (const raw of fs.readFileSync(termsFile, 'utf8').split(/\r?\n/)) {
    const t = raw.trim();
    if (!t || t.startsWith('#')) continue;
    termsCount += 1;
    rules.push(
      t.startsWith('=')
        ? { name: 'private term', re: new RegExp(`(?<![A-Za-z0-9])${escape(t.slice(1))}(?![A-Za-z0-9])`, 'g') }
        : { name: 'private term', re: new RegExp(escape(t), 'gi') },
    );
  }
} else {
  console.error(`Warning: private terms list missing (${termsFile}); only the generic patterns are checked.`);
}

const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
const hits = [];
for (const file of files) {
  if (file === 'package-lock.json' || file === 'LICENSE') continue;
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    continue;
  }
  for (const rule of rules) {
    for (const m of text.matchAll(rule.re)) {
      if (rule.allow?.(m[0])) continue;
      const line = text.slice(0, m.index).split('\n').length;
      // The term itself is not displayed (it is private): only the file, the line and the rule.
      hits.push(`${file}:${line} — ${rule.name}${rule.name === 'private term' ? '' : ` (${m[0].slice(0, 12)}…)`}`);
    }
  }
}

console.error(`check-privacy: ${files.length} tracked file(s), ${termsCount} private term(s), ${hits.length} alert(s).`);
if (hits.length) {
  for (const h of hits) console.error(`  ${h}`);
  process.exit(1);
}
