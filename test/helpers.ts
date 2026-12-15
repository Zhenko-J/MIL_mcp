import fs from 'node:fs';
import path from 'node:path';

/** Loads an anonymized fixture from test/fixtures (path relative to the repository root). */
export function fixture<T = unknown>(name: string): T {
  return JSON.parse(fs.readFileSync(path.join(process.cwd(), 'test', 'fixtures', name), 'utf8')) as T;
}

/** Stable anonymized ids (see the anonymizer): home and test board. */
export const ROOT_ID = '1Xe000TESTCL01';
export const TEST_BOARD_ID = '1Xe000TESTCL02';
