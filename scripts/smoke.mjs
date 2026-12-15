// End-to-end smoke test: starts the server over stdio and calls the tools the way Claude would.
// Usage: node scripts/smoke.mjs <test_board_id> [--write]
// Session: the one from "npm run session" (or MILANOTE_SESSION_TOKEN).
// --write adds MILANOTE_ENABLE_WRITE=1 and, on the test board only: note (extended by edit_note), link, image,
// task list (checked then unchecked), sub-board, column; moves the link into the column then back to the canvas,
// sends the note to the sub-board, moves the image to the trash then restores it; finally everything goes to the trash.
// Prints only counts for list_boards (home board titles may be confidential).
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

/** Valid 64x64 PNG (blue/white checkerboard), generated without dependencies. */
function makePng() {
  const w = 64, h = 64, raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const i = y * (w * 4 + 1) + 1 + x * 4, on = ((x >> 3) + (y >> 3)) % 2 === 0;
      raw[i] = on ? 30 : 255; raw[i + 1] = on ? 90 : 255; raw[i + 2] = on ? 200 : 255; raw[i + 3] = 255;
    }
  }
  const crc = (buf) => { let c = ~0; for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return (~c) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const [, , testBoardId, flag] = process.argv;
if (!testBoardId) throw new Error('Usage: node scripts/smoke.mjs <test_board_id> [--write]');
const write = flag === '--write';

const transport = new StdioClientTransport({
  command: process.execPath,
  args: ['dist/src/server.js'],
  env: { ...process.env, MILANOTE_ENABLE_WRITE: write ? '1' : '0' },
  stderr: 'inherit',
});
const client = new Client({ name: 'smoke', version: '0.0.0' });
await client.connect(transport);

const call = async (name, args) => {
  const r = await client.callTool({ name, arguments: args });
  if (r.isError) throw new Error(`${name}: ${r.content?.[0]?.text}`);
  return r.structuredContent;
};

const tools = await client.listTools();
console.log(`tools (${tools.tools.length}):`, tools.tools.map((t) => t.name).join(', '));

const st = await call('session_status', { check: true });
console.log(`session_status: source ${st.source}, ${st.daysLeft ?? '?'} days left, accepted=${st.valid}, refresh ${st.autoRefresh}`);
if (!st.valid) throw new Error(`session refused: ${st.error}`);

const lb = await call('list_boards', {});
console.log(`list_boards (home): ${lb.boards.length} boards, including ${lb.boards.filter((b) => b.isAlias).length} aliases`);

const gb = await call('get_board', { board_id: `https://app.milanote.com/${testBoardId}/test` });
console.log(`get_board (by URL): "${gb.board?.title}", ${gb.elements.length} elements:`);
for (const e of gb.elements) console.log(`  - ${e.type} ${e.section} ${e.text ?? e.url ?? e.imageUrl ?? e.title ?? ''}`.replace(/\n/g, ' / '));

const dn = await call('add_note', { board_id: testBoardId, title: 'Smoke', body: 'dry run', dry_run: true });
console.log(`add_note dry_run: ${dn.dryRun}, ${dn.actions.length} action, type ${dn.actions[0].type}/${dn.actions[0].elementType}`);
const dl = await call('add_link', { board_id: testBoardId, url: 'https://example.com/', dry_run: true });
console.log(`add_link dry_run: ${dl.dryRun}, ${dl.actions.length} actions`);
const ex = await call('export_board_markdown', { board_id: testBoardId, depth: 1 });
console.log(`export_board_markdown: ${ex.boardsExported.length} board(s), ${ex.skipped.length} skipped, ${ex.markdown.length} characters, first line "${ex.markdown.split('\n')[0]}"`);
const sb = await call('search_boards', { query: 'MCP', limit: 5 });
console.log(`search_boards: ${sb.total} board(s) for "MCP", first: ${sb.hits[0]?.title ?? '(none)'} with ${sb.hits[0]?.matches.length ?? 0} excerpt(s)`);
const dt = await call('add_task', { board_id: testBoardId, title: 'Smoke', tasks: ['a', 'b'], dry_run: true });
console.log(`add_task dry_run: ${dt.actions.length} actions (${dt.actions.map((a) => a.elementType).join(',')})`);
const db = await call('create_board', { parent_board_id: testBoardId, title: 'Smoke', dry_run: true });
console.log(`create_board dry_run: ${db.actions.length} actions (${db.actions.map((a) => a.type).join(',')})`);
const pngPath = path.join(os.tmpdir(), 'milanote-mcp-smoke.png');
fs.writeFileSync(pngPath, makePng());
const di = await call('add_image', { board_id: testBoardId, file_path: pngPath, caption: 'Test image', dry_run: true });
console.log(`add_image dry_run: ${di.dryRun}, ${di.actions.length} actions, ${JSON.stringify(di.actions[2].updates[0].changes.image)}`);

if (!write) {
  const r = await client.callTool({ name: 'add_note', arguments: { board_id: testBoardId, body: 'x' } });
  console.log(`add_note without MILANOTE_ENABLE_WRITE: refused=${!!r.isError}`);
} else {
  const created = [];
  try {
    const n = await call('add_note', {
      board_id: testBoardId,
      title: 'Note created by milanote-mcp',
      body: 'Line **bold** and [link](https://example.com)\n- bullet 1\n- bullet 2',
    });
    created.push(n.elementId);
    console.log(`add_note: ${n.elementId} confirmed → ${JSON.stringify(n.element?.text)}`);
    const en = await call('edit_note', { board_id: testBoardId, element_id: n.elementId, body: 'Line added by edit_note', mode: 'append' });
    console.log(`edit_note (append): confirmed → ${JSON.stringify(en.element?.text)}`);
    const l = await call('add_link', { board_id: testBoardId, url: 'https://example.com/' });
    created.push(l.elementId);
    console.log(`add_link: ${l.elementId} confirmed → ${l.element?.url} "${l.element?.title}"`);
    const i = await call('add_image', { board_id: testBoardId, file_path: pngPath, caption: 'Image uploaded by milanote-mcp', width: 34 });
    created.push(i.elementId);
    console.log(`add_image: ${i.elementId} confirmed → ${i.element?.imageUrl ? 'URL ok' : 'no URL'} "${i.element?.caption}"`);
    const t = await call('add_task', { board_id: testBoardId, title: 'milanote-mcp tasks', tasks: ['First task', 'Second task'] });
    created.push(t.elementId);
    console.log(`add_task: list ${t.elementId} confirmed, ${t.taskIds.length} task(s)`);
    const done = await call('set_tasks_done', { board_id: testBoardId, task_ids: [t.taskIds[0]], done: true });
    console.log(`set_tasks_done (check): ${JSON.stringify(done.tasks)}`);
    const gl = await call('get_board', { board_id: testBoardId });
    console.log(`get_board: tasks read → ${JSON.stringify(gl.elements.find((e) => e.id === t.elementId)?.tasks?.map((x) => x.done))}`);
    const undone = await call('set_tasks_done', { board_id: testBoardId, task_ids: [t.taskIds[0]], done: false });
    console.log(`set_tasks_done (uncheck): ${JSON.stringify(undone.tasks)}`);
    const b = await call('create_board', { parent_board_id: testBoardId, title: 'Smoke sub-board', color: '#7db4c0' });
    created.push(b.elementId);
    console.log(`create_board: ${b.elementId} confirmed → "${b.element?.title}"`);
    const col = await call('create_column', { board_id: testBoardId, title: 'Smoke column' });
    created.push(col.elementId);
    console.log(`create_column: ${col.elementId} confirmed → "${col.element?.title}"`);
    const mc = await call('move_elements', { board_id: testBoardId, element_ids: [l.elementId], column_id: col.elementId });
    console.log(`move_elements (into the column): ${JSON.stringify(mc.moved)}`);
    const mk = await call('move_elements', { board_id: testBoardId, element_ids: [l.elementId] });
    console.log(`move_elements (back to the canvas): ${JSON.stringify(mk.moved)}`);
    const mb = await call('move_elements', { board_id: testBoardId, element_ids: [n.elementId], target_board_id: b.elementId });
    created.splice(created.indexOf(n.elementId), 1); // the note now belongs to the sub-board
    console.log(`move_elements (to the sub-board): ${JSON.stringify(mb.moved)}`);
    await call('trash_elements', { board_id: testBoardId, element_ids: [i.elementId] });
    const lt = await call('list_trash', { board_id: testBoardId, limit: 5 });
    console.log(`list_trash: ${lt.items.length} element(s), image present=${lt.items.some((x) => x.id === i.elementId)}, hasMore=${lt.hasMore}`);
    const rs = await call('restore_elements', { board_id: testBoardId, element_ids: [i.elementId] });
    console.log(`restore_elements: ${JSON.stringify(rs.restored)}`);
    const gb2 = await call('get_board', { board_id: testBoardId });
    console.log(`get_board after writes: ${gb2.elements.length} elements (${gb2.elements.map((e) => e.type).join(', ')})`);
  } finally {
    // Cleanup: everything still on the test board goes to the trash. A failure here is printed without
    // hiding the original error.
    const onBoard = new Set((await call('get_board', { board_id: testBoardId }).catch(() => ({ elements: [] }))).elements.map((e) => e.id));
    const left = created.filter((id) => onBoard.has(id));
    if (left.length) {
      try {
        const tr = await call('trash_elements', { board_id: testBoardId, element_ids: left });
        console.log(`trash_elements (test board cleanup): ${tr.trashed.length}/${left.length} moved to the trash`);
      } catch (err) {
        console.error(`incomplete cleanup: ${err.message}`);
      }
    }
  }
}
fs.rmSync(pngPath, { force: true });
await client.close();
