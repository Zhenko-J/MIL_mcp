import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { MilanoteError } from '../client/errors.js';
import type { Milanote } from '../milanote.js';
import { ok, run } from './result.js';

/**
 * Local Markdown write: the .md extension is mandatory, and an existing file is never overwritten without
 * `overwrite: true` (the tool reads Milanote; it must not be able to replace any file on the machine).
 */
export async function writeMarkdownFile(outputPath: string, markdown: string, overwrite: boolean): Promise<string> {
  const target = path.resolve(outputPath);
  if (path.extname(target).toLowerCase() !== '.md') throw new MilanoteError(`output_path must end with .md: ${target}`);
  const exists = await fs.stat(target).catch(() => undefined);
  if (exists?.isDirectory()) throw new MilanoteError(`output_path is a directory: ${target}`);
  if (exists && !overwrite) throw new MilanoteError(`The file already exists: ${target} (overwrite: true to replace it).`);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, markdown, { encoding: 'utf8', flag: overwrite ? 'w' : 'wx' });
  return target;
}

export function registerExportBoardMarkdown(server: McpServer, mn: Milanote): void {
  server.registerTool(
    'export_board_markdown',
    {
      title: 'Export a board to Markdown',
      description:
        'Renders the content of a Milanote board as Markdown (notes with headings/lists/bold, links, images, files, ' +
        'columns, checked or unchecked tasks, tables, sub-boards). `depth` > 0 includes sub-boards (one REST call per ' +
        'board, 25 boards max; an unreadable sub-board is mentioned and listed in `skipped`). Changes nothing in Milanote; ' +
        '`output_path` also writes a local .md file (refused if it already exists, unless overwrite=true).',
      inputSchema: {
        board_id: z.string().describe('Id of the board to export or its app.milanote.com URL'),
        depth: z.number().int().min(0).max(3).default(0).describe('Depth of included sub-boards (0 = only mentioned)'),
        output_path: z.string().optional().describe('Local path of the .md file to write (optional)'),
        overwrite: z.boolean().default(false).describe('true: replaces output_path if it already exists'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    ({ board_id, depth, output_path, overwrite }) =>
      run(async () => {
        const res = await mn.exportBoardMarkdown({ boardId: board_id, depth });
        const written = output_path ? await writeMarkdownFile(output_path, res.markdown, overwrite) : undefined;
        const skipped = res.skipped.length ? `, ${res.skipped.length} unreadable sub-board(s)` : '';
        return ok(
          `Board ${res.boardId} exported (${res.boardsExported.length} board(s)${skipped}, ${res.markdown.length} characters${written ? `, written to ${written}` : ''}).`,
          { ...res, outputPath: written },
        );
      }),
  );
}
