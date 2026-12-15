import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Milanote } from '../milanote.js';
import { ok, run } from './result.js';

export function registerAddLink(server: McpServer, mn: Milanote): void {
  server.registerTool(
    'add_link',
    {
      title: 'Add a link card',
      description:
        'Adds a link card to the canvas of a Milanote board. Milanote fetches the preview ' +
        '(title, description); `title` overrides it. Real write only if MILANOTE_ENABLE_WRITE=1; ' +
        'dry_run=true returns the actions without sending anything. No automatic retry.',
      inputSchema: {
        board_id: z.string().describe('Target board id (14 characters) or its app.milanote.com URL'),
        url: z.url().describe('Link URL'),
        title: z.string().max(500).optional().describe('Displayed title, instead of the preview title'),
        dry_run: z.boolean().default(false).describe('true: builds the actions without sending them'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    ({ board_id, url, title, dry_run }) =>
      run(async () => {
        const res = await mn.addLink({ boardId: board_id, url, title, dryRun: dry_run });
        return ok(
          res.dryRun ? `dry_run: link ${res.elementId} not sent.` : `Link ${res.elementId} created and confirmed on ${res.boardId}.`,
          res,
        );
      }),
  );
}
