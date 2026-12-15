import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Milanote } from '../milanote.js';
import { ok, run } from './result.js';

export function registerSessionStatus(server: McpServer, mn: Milanote): void {
  server.registerTool(
    'session_status',
    {
      title: 'Milanote session status',
      description:
        'Tells whether a Milanote session is available, its source (file from "npm run session" or variable), its ' +
        'expiry in days, whether writes are enabled and the state of automatic refresh. `check=true` ' +
        'queries Milanote to verify that the session is accepted. Call it first when another tool fails ' +
        'for a session reason. Never returns the token.',
      inputSchema: { check: z.boolean().default(false).describe('true: checks the session with Milanote (one REST call)') },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
    },
    ({ check }) =>
      run(async () => {
        const s = await mn.sessionStatus({ check });
        const summary = !s.configured
          ? 'No usable Milanote session.'
          : `Session ${s.source}${s.daysLeft !== undefined ? `, expires in ${s.daysLeft} d` : ''}${s.valid === undefined ? '' : s.valid ? ', accepted by Milanote' : ', REFUSED by Milanote'}; writes ${s.writesEnabled ? 'enabled' : 'disabled'}.`;
        return ok(summary, s);
      }),
  );
}
