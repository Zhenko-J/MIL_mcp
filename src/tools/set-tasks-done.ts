import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Milanote } from '../milanote.js';
import { ok, run } from './result.js';

export function registerSetTasksDone(server: McpServer, mn: Milanote): void {
  server.registerTool(
    'set_tasks_done',
    {
      title: 'Check or uncheck tasks',
      description:
        'Checks (done=true) or unchecks (done=false) tasks of a task list on a Milanote board. Task ids ' +
        'are in the `tasks` field of the lists returned by get_board. The resulting state is read back before being ' +
        'reported. Real write only if MILANOTE_ENABLE_WRITE=1; dry_run=true returns the actions without sending ' +
        'anything. No automatic retry.',
      inputSchema: {
        board_id: z.string().describe('Id (or URL) of the board that contains the list'),
        task_ids: z.array(z.string()).min(1).max(50).describe('Task ids'),
        done: z.boolean().default(true).describe('true: check; false: uncheck'),
        dry_run: z.boolean().default(false).describe('true: builds the actions without sending them'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    ({ board_id, task_ids, done, dry_run }) =>
      run(async () => {
        const res = await mn.setTasksDone({ boardId: board_id, taskIds: task_ids, done, dryRun: dry_run });
        return ok(
          res.dryRun
            ? `dry_run: ${task_ids.length} task(s) not changed.`
            : `${res.tasks.length} task(s) ${done ? 'checked' : 'unchecked'} and confirmed.`,
          res,
        );
      }),
  );
}
