import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Milanote } from '../milanote.js';
import { ok, run } from './result.js';

export function registerGetBoard(server: McpServer, mn: Milanote): void {
  server.registerTool(
    'get_board',
    {
      title: 'Read the content of a Milanote board',
      description:
        'Returns the structured content of a board: notes (text), links (url, title), images (url), sub-boards, columns, ' +
        'with section (CANVAS, or INBOX for "Unsorted") and position. Elements stored in a column carry the column title.',
      inputSchema: { board_id: z.string().describe('Board id (14 characters) or its app.milanote.com/<id>/… URL') },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    ({ board_id }) =>
      run(async () => {
        const res = await mn.getBoard(board_id);
        return ok(`Board "${res.board?.title ?? board_id}": ${res.elements.length} element(s).`, res);
      }),
  );
}
