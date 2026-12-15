import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Milanote } from '../milanote.js';
import { ok, run } from './result.js';

export function registerAddNote(server: McpServer, mn: Milanote): void {
  server.registerTool(
    'add_note',
    {
      title: 'Add a note',
      description:
        'Adds a note card to the canvas of a Milanote board. The title becomes the first paragraph. The text is read ' +
        'as Markdown line by line: `# heading`, `- bullet`, `1. number`, `> quote`, **bold**, *italic*, `code`, ' +
        '[text](url); one line = one block. Real write only if MILANOTE_ENABLE_WRITE=1; dry_run=true returns ' +
        'the action without sending anything. No automatic retry. To change an existing note: edit_note.',
      inputSchema: {
        board_id: z.string().describe('Target board id (14 characters) or its app.milanote.com URL'),
        title: z.string().max(500).optional().describe('Note title (first paragraph)'),
        body: z.string().max(20_000).describe('Note text in Markdown; one line = one block'),
        dry_run: z.boolean().default(false).describe('true: builds the action without sending it'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    ({ board_id, title, body, dry_run }) =>
      run(async () => {
        const res = await mn.addNote({ boardId: board_id, title, body, dryRun: dry_run });
        return ok(
          res.dryRun ? `dry_run: note ${res.elementId} not sent.` : `Note ${res.elementId} created and confirmed on ${res.boardId}.`,
          res,
        );
      }),
  );
}
