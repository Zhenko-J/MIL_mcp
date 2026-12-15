import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Milanote } from '../milanote.js';
import { ok, run } from './result.js';

export function registerTrashElements(server: McpServer, mn: Milanote): void {
  server.registerTool(
    'trash_elements',
    {
      title: 'Move elements to the trash',
      description:
        "Moves elements of a Milanote board to that board's trash (same action as the Delete key in the " +
        'web client: restorable from the trash, no permanent deletion). The elements must belong to the ' +
        'given board. Real write only if MILANOTE_ENABLE_WRITE=1; dry_run=true returns the action without sending ' +
        'anything. No automatic retry.',
      inputSchema: {
        board_id: z.string().describe('Id (or URL) of the board that contains the elements'),
        element_ids: z.array(z.string()).min(1).max(100).describe('Ids of the elements to move to the trash'),
        dry_run: z.boolean().default(false).describe('true: builds the action without sending it'),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    ({ board_id, element_ids, dry_run }) =>
      run(async () => {
        const res = await mn.trashElements({ boardId: board_id, elementIds: element_ids, dryRun: dry_run });
        return ok(
          res.dryRun
            ? `dry_run: ${element_ids.length} element(s) not moved.`
            : `${res.trashed.length} element(s) moved to the trash of ${res.boardId}.`,
          res,
        );
      }),
  );
}
