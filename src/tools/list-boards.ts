import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Milanote } from '../milanote.js';
import { ok, run } from './result.js';

export function registerListBoards(server: McpServer, mn: Milanote): void {
  server.registerTool(
    'list_boards',
    {
      title: 'List Milanote boards',
      description:
        'Lists the boards (and board aliases) contained in a Milanote board, including those stored in columns. ' +
        'Without board_id, starts from the home board. Returns id, title, target board (for an alias) and column.',
      inputSchema: { board_id: z.string().optional().describe('Parent board id or URL; defaults to the home board') },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    ({ board_id }) =>
      run(async () => {
        const res = await mn.listBoards(board_id);
        return ok(`${res.boards.length} board(s) in ${res.boardId}.`, res);
      }),
  );
}
