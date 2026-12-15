import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Milanote } from '../milanote.js';
import { ok, run } from './result.js';

export function registerAddTask(server: McpServer, mn: Milanote): void {
  server.registerTool(
    'add_task',
    {
      title: 'Add a task list',
      description:
        'Creates a "task list" card on the canvas of a Milanote board, with an optional title and one task per ' +
        'entry of `tasks` (plain text, unchecked). Real write only if MILANOTE_ENABLE_WRITE=1; ' +
        'dry_run=true returns the actions without sending anything. No automatic retry.',
      inputSchema: {
        board_id: z.string().describe('Target board id (14 characters) or its app.milanote.com URL'),
        title: z.string().max(200).optional().describe('List title (shown if given)'),
        tasks: z.array(z.string().min(1).max(2000)).min(1).max(50).describe('Tasks, in order'),
        dry_run: z.boolean().default(false).describe('true: builds the actions without sending them'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    ({ board_id, title, tasks, dry_run }) =>
      run(async () => {
        const res = await mn.addTaskList({ boardId: board_id, title, tasks, dryRun: dry_run });
        return ok(
          res.dryRun
            ? `dry_run: list ${res.elementId} (${tasks.length} task(s)) not sent.`
            : `List ${res.elementId} created and confirmed on ${res.boardId} with ${res.taskIds?.length ?? 0} task(s).`,
          res,
        );
      }),
  );
}
