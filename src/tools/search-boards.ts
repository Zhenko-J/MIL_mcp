import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Milanote } from '../milanote.js';
import { ok, run } from './result.js';

export function registerSearchBoards(server: McpServer, mn: Milanote): void {
  server.registerTool(
    'search_boards',
    {
      title: 'Search Milanote',
      description:
        'Server-side full-text search across all boards of the account (same call as the web client search). ' +
        'Returns the boards that contain the text, with their path, and for each one the matching elements with an ' +
        'excerpt. Read-only.',
      inputSchema: {
        query: z.string().min(1).max(200).describe('Text to search for'),
        limit: z.number().int().min(1).max(100).default(25).describe('Maximum number of boards returned'),
        sort: z.enum(['viewed', 'modified']).default('viewed').describe('Order: last viewed (default) or last modified'),
      },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
    },
    ({ query, limit, sort }) =>
      run(async () => {
        const res = await mn.searchBoards({ query, limit, sort });
        return ok(`${res.total} board(s) for "${query}"${res.hits.length < res.total ? ` (${res.hits.length} returned)` : ''}.`, res);
      }),
  );
}
