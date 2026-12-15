import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Milanote } from '../milanote.js';
import { ok, run } from './result.js';

export function registerMoveElements(server: McpServer, mn: Milanote): void {
  server.registerTool(
    'move_elements',
    {
      title: 'Move elements',
      description:
        'Moves elements of a Milanote board, like a drag and drop: `column_id` puts them at the end of a column ' +
        '(of the board, or of target_board_id); `target_board_id` alone sends them to the "Unsorted" section of another ' +
        'board; with neither, elements stored in a column go back to the canvas. A sub-board moves ' +
        'with all its content. Real write only if MILANOTE_ENABLE_WRITE=1; dry_run=true returns the action ' +
        'without sending anything. No automatic retry.',
      inputSchema: {
        board_id: z.string().describe('Id (or URL) of the board that contains the elements'),
        element_ids: z.array(z.string()).min(1).max(100).describe('Element ids (id field from get_board)'),
        target_board_id: z.string().optional().describe('Destination board (id or URL); defaults to the same board'),
        column_id: z.string().optional().describe('Destination column (id from get_board, type COLUMN)'),
        dry_run: z.boolean().default(false).describe('true: builds the action without sending it'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    ({ board_id, element_ids, target_board_id, column_id, dry_run }) =>
      run(async () => {
        const res = await mn.moveElements({ boardId: board_id, elementIds: element_ids, targetBoardId: target_board_id, columnId: column_id, dryRun: dry_run });
        const where = column_id ? `column ${column_id}` : res.targetBoardId !== res.boardId ? `"Unsorted" of ${res.targetBoardId}` : 'canvas';
        return ok(res.dryRun ? `dry_run: ${element_ids.length} element(s) not moved.` : `${res.moved.length} element(s) moved to ${where} and confirmed.`, res);
      }),
  );
}

export function registerCreateColumn(server: McpServer, mn: Milanote): void {
  server.registerTool(
    'create_column',
    {
      title: 'Create a column',
      description:
        'Creates a column on the canvas of a Milanote board, with an optional title; then put elements into it with ' +
        'move_elements (column_id). Real write only if MILANOTE_ENABLE_WRITE=1; dry_run=true returns the ' +
        'actions without sending anything. No automatic retry.',
      inputSchema: {
        board_id: z.string().describe('Board id (or URL)'),
        title: z.string().max(200).optional().describe('Column title'),
        dry_run: z.boolean().default(false).describe('true: builds the actions without sending them'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    ({ board_id, title, dry_run }) =>
      run(async () => {
        const res = await mn.createColumn({ boardId: board_id, title, dryRun: dry_run });
        return ok(res.dryRun ? `dry_run: column ${res.elementId} not created.` : `Column ${res.elementId} created and confirmed on ${res.boardId}.`, res);
      }),
  );
}
