import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { MilanoteError } from '../client/errors.js';

/**
 * Tool response: short text summary + compact JSON (no indentation: about a third fewer tokens),
 * and the same data in `structuredContent` for clients that read it.
 */
export function ok(summary: string, data: object): CallToolResult {
  return {
    content: [{ type: 'text', text: `${summary}\n${JSON.stringify(data)}` }],
    structuredContent: data as Record<string, unknown>,
  };
}

/** Readable error; never contains the token (error messages do not include it). */
export function fail(err: unknown): CallToolResult {
  const message = err instanceof MilanoteError ? err.message : `Unexpected error: ${err instanceof Error ? err.message : String(err)}`;
  return { isError: true, content: [{ type: 'text', text: message }] };
}

export async function run(fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (err) {
    return fail(err);
  }
}
