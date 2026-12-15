import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Milanote } from '../milanote.js';
import { ok, run } from './result.js';

export function registerEditNote(server: McpServer, mn: Milanote): void {
  server.registerTool(
    'edit_note',
    {
      title: 'Edit a note',
      description:
        'Replaces (replace mode) or appends to (append mode) the text of an existing note on a Milanote board. ' +
        'Same line-by-line Markdown as add_note. Replaced text cannot be recovered by the server: read the note ' +
        '(get_board) before a replace. Real write only if MILANOTE_ENABLE_WRITE=1; dry_run=true returns ' +
        'the action without sending anything. No automatic retry.',
      inputSchema: {
        board_id: z.string().describe('Id (or URL) of the board that contains the note'),
        element_id: z.string().describe('Note id (id field from get_board)'),
        title: z.string().max(500).optional().describe('Title (first paragraph of the appended or new text)'),
        body: z.string().max(20_000).describe('Text in Markdown; one line = one block'),
        mode: z.enum(['replace', 'append']).default('append').describe('append (default): adds at the end; replace: replaces the whole text'),
        dry_run: z.boolean().default(false).describe('true: builds the action without sending it'),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    ({ board_id, element_id, title, body, mode, dry_run }) =>
      run(async () => {
        const res = await mn.editNote({ boardId: board_id, elementId: element_id, title, body, mode, dryRun: dry_run });
        return ok(
          res.dryRun ? `dry_run: note ${res.elementId} not changed.` : `Note ${res.elementId} edited (${mode}) and confirmed.`,
          res,
        );
      }),
  );
}
