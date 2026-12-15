import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Milanote } from '../milanote.js';
import { ok, run } from './result.js';

export function registerListTrash(server: McpServer, mn: Milanote): void {
  server.registerTool(
    'list_trash',
    {
      title: "List a board's trash",
      description:
        'Lists the elements moved to the trash of a Milanote board (most recent first), with the date and ' +
        'the restore location, to find the ids to pass to restore_elements. Reads the first page of the ' +
        'account trash (`hasMore` tells whether older ones exist, not read). Read-only.',
      inputSchema: {
        board_id: z.string().describe('Board id (or URL)'),
        limit: z.number().int().min(1).max(200).default(50).describe('Maximum number of elements returned'),
      },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
    },
    ({ board_id, limit }) =>
      run(async () => {
        const res = await mn.listTrash({ boardId: board_id, limit });
        return ok(
          `${res.items.length} element(s) in the trash of ${res.boardId}${res.hasMore ? ' (account trash partly read: older elements may be missing)' : ''}.`,
          res,
        );
      }),
  );
}

export function registerRestoreElements(server: McpServer, mn: Milanote): void {
  server.registerTool(
    'restore_elements',
    {
      title: 'Restore from the trash',
      description:
        "Puts elements from a board's trash back to their original location (canvas, column), or on the canvas if " +
        'that location no longer exists. Ids given by list_trash or by trash_elements. Real write only if ' +
        'MILANOTE_ENABLE_WRITE=1; dry_run=true returns the action without sending anything. No automatic retry.',
      inputSchema: {
        board_id: z.string().describe('Id (or URL) of the board whose trash contains the elements'),
        element_ids: z.array(z.string()).min(1).max(100).describe('Ids of the elements to restore'),
        dry_run: z.boolean().default(false).describe('true: builds the action without sending it'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    ({ board_id, element_ids, dry_run }) =>
      run(async () => {
        const res = await mn.restoreElements({ boardId: board_id, elementIds: element_ids, dryRun: dry_run });
        return ok(res.dryRun ? `dry_run: ${element_ids.length} element(s) not restored.` : `${res.restored.length} element(s) restored and confirmed.`, res);
      }),
  );
}
