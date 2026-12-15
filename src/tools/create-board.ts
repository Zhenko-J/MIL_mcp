import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Milanote } from '../milanote.js';
import { ok, run } from './result.js';

export function registerCreateBoard(server: McpServer, mn: Milanote): void {
  server.registerTool(
    'create_board',
    {
      title: 'Create a sub-board',
      description:
        'Creates a sub-board (title, optional color) on the canvas of a Milanote board, then returns its id. ' +
        'Real write only if MILANOTE_ENABLE_WRITE=1; dry_run=true returns the actions without sending anything. ' +
        'No automatic retry.',
      inputSchema: {
        parent_board_id: z.string().describe('Parent board id or its app.milanote.com URL'),
        title: z.string().min(1).max(200).describe('Title of the new board'),
        color: z
          .string()
          .regex(/^#[0-9a-fA-F]{6}$/)
          .optional()
          .describe('Hexadecimal color (#rrggbb); otherwise Milanote chooses'),
        dry_run: z.boolean().default(false).describe('true: builds the actions without sending them'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    ({ parent_board_id, title, color, dry_run }) =>
      run(async () => {
        const res = await mn.createBoard({ parentBoardId: parent_board_id, title, color, dryRun: dry_run });
        return ok(
          res.dryRun ? `dry_run: board ${res.elementId} not created.` : `Board "${title}" created (${res.elementId}) in ${res.boardId}.`,
          res,
        );
      }),
  );
}
