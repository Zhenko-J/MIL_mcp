import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Milanote } from '../milanote.js';
import { ok, run } from './result.js';

export function registerAddImage(server: McpServer, mn: Milanote): void {
  server.registerTool(
    'add_image',
    {
      title: 'Add an image',
      description:
        'Uploads a local image file (PNG, JPEG, GIF, WebP, 25 MB max) and places it on the canvas of a Milanote board. ' +
        'Sequence: element creation, signed URL, S3 upload, metadata update, read-back. ' +
        'Real write only if MILANOTE_ENABLE_WRITE=1; dry_run=true reads the file and returns the actions without ' +
        'sending anything. No automatic retry.',
      inputSchema: {
        board_id: z.string().describe('Target board id (14 characters) or its app.milanote.com URL'),
        file_path: z.string().describe('Absolute local path of the image file'),
        caption: z.string().max(2000).optional().describe('Caption shown under the image (plain text)'),
        width: z.number().int().min(8).max(120).default(34).describe('Element width in Milanote grid units (1 unit = 10 px); 34 = width of a standard note'),
        dry_run: z.boolean().default(false).describe('true: builds the actions without sending them'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    ({ board_id, file_path, caption, width, dry_run }) =>
      run(async () => {
        const res = await mn.addImage({ boardId: board_id, filePath: file_path, caption, width, dryRun: dry_run });
        return ok(
          res.dryRun ? `dry_run: image ${res.elementId} not sent.` : `Image ${res.elementId} uploaded and confirmed on ${res.boardId}.`,
          res,
        );
      }),
  );
}
