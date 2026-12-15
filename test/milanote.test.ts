import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { MilanoteError, MilanoteUnconfirmedWriteError, MilanoteWriteDisabledError } from '../src/client/errors.js';
import { Milanote } from '../src/milanote.js';
import { writeMarkdownFile } from '../src/tools/export-board-markdown.js';
import { BOARD, FakeMilanote, makeMilanote, OTHER_BOARD, SETTINGS, tinyPng } from './fakes.js';

const count = (log: string[], entry: string) => log.filter((l) => l === entry).length;

test('add_note dry_run: action built, nothing sent', async () => {
  const fake = new FakeMilanote();
  const res = await makeMilanote(fake, { enableWrite: false }).addNote({ boardId: BOARD, title: 'T', body: '- a', dryRun: true });
  assert.equal(res.dryRun, true);
  assert.equal(res.actions?.length, 1);
  assert.equal(fake.emitted.length, 0);
});

test('writes disabled: refused before any read or send', async () => {
  const fake = new FakeMilanote();
  await assert.rejects(makeMilanote(fake, { enableWrite: false }).addNote({ boardId: BOARD, body: 'x', dryRun: false }), MilanoteWriteDisabledError);
  assert.deepEqual(fake.log, []);
});

test('add_note: read back until the note appears, a single send, response without the action details', async () => {
  const fake = new FakeMilanote();
  fake.visibleAfterReads = 2; // visible on the 3rd read-back
  const res = await makeMilanote(fake).addNote({ boardId: BOARD, title: 'Title', body: 'Line **bold**', dryRun: false });
  assert.equal(count(fake.log, 'emit ELEMENT_CREATE'), 1);
  assert.equal(count(fake.log, 'GET elements'), 3);
  assert.equal(res.element?.text, 'Title\nLine bold');
  assert.equal(res.actions, undefined);
  assert.equal(res.actionsSent, 1);
});

test('write acknowledged without effect: "unconfirmed" error, never a second send', async () => {
  const fake = new FakeMilanote();
  fake.dropActions = true;
  await assert.rejects(makeMilanote(fake).addNote({ boardId: BOARD, body: 'x', dryRun: false }), MilanoteUnconfirmedWriteError);
  assert.equal(fake.emitted.length, 1);
  assert.equal(count(fake.log, 'GET elements'), 3);
});

test('add_image: an upload failure moves the empty card to the trash and says so', async () => {
  const fake = new FakeMilanote();
  fake.presignFails = true;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'milanote-mcp-test-'));
  const file = path.join(dir, 'x.png');
  fs.writeFileSync(file, tinyPng());
  try {
    await assert.rejects(makeMilanote(fake).addImage({ boardId: BOARD, filePath: file, dryRun: false }), (e: Error) => /trash/.test(e.message));
    const types = fake.emitted.map((a) => a.type);
    assert.deepEqual(types, ['ELEMENT_CREATE', 'ELEMENT_MOVE_MULTI']);
    const id = String(fake.emitted[0]!.id);
    assert.equal(fake.els.get(id)?.location?.section, 'TRASH');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('add_image: full sequence confirmed (creation, presign, S3, update)', async () => {
  const fake = new FakeMilanote();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'milanote-mcp-test-'));
  const file = path.join(dir, 'photo test.png');
  fs.writeFileSync(file, tinyPng());
  try {
    const res = await makeMilanote(fake).addImage({ boardId: BOARD, filePath: file, caption: 'Caption', dryRun: false });
    assert.match(res.element?.imageUrl ?? '', /^https:\/\/app\.milanote\.com\/media\/p\/images\/.+\/photo-test\.png$/);
    assert.equal(res.element?.caption, 'Caption');
    assert.ok(fake.log.indexOf('PUT s3') < fake.log.lastIndexOf('emit ELEMENT_UPDATE'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('two simultaneous writes run one after the other: different positions', async () => {
  const fake = new FakeMilanote();
  const mn = makeMilanote(fake);
  const [a, b] = await Promise.all([
    mn.addNote({ boardId: BOARD, body: 'a', dryRun: false }),
    mn.addNote({ boardId: BOARD, body: 'b', dryRun: false }),
  ]);
  assert.notEqual(a.element?.y, b.element?.y);
  // The 2nd board read follows the read-back of the 1st write.
  const firstConfirm = fake.log.indexOf('GET elements');
  const secondBoardRead = fake.log.indexOf('GET boards', fake.log.indexOf('GET boards') + 1);
  assert.ok(firstConfirm < secondBoardRead);
});

test('export: an unreadable sub-board is mentioned and listed in skipped, without failing the export', async () => {
  const fake = new FakeMilanote();
  const sub = '1Xe000TESTCL20';
  fake.add({ id: sub, elementType: 'BOARD', location: { parentId: BOARD, section: 'CANVAS', position: { x: 0, y: 0 } }, content: { title: 'Sub' } });
  fake.failingBoards.add(sub);
  const res = await makeMilanote(fake).exportBoardMarkdown({ boardId: BOARD, depth: 1 });
  assert.deepEqual(res.boardsExported, [BOARD], 'neither the unreadable sub-board nor the parent board (ancestor)');
  assert.equal(res.skipped.length, 1);
  assert.equal(res.skipped[0]!.boardId, sub);
  assert.match(res.markdown, /Sub/);
  fake.failingBoards.add(BOARD);
  await assert.rejects(makeMilanote(fake).exportBoardMarkdown({ boardId: BOARD, depth: 0 }), /404/);
});

test('trash_elements refuses an element from another board', async () => {
  const fake = new FakeMilanote();
  const foreign = '1Xe000TESTCL30';
  fake.add({ id: foreign, elementType: 'CARD', location: { parentId: OTHER_BOARD, section: 'CANVAS' }, content: {} });
  await assert.rejects(makeMilanote(fake).trashElements({ boardId: BOARD, elementIds: [foreign], dryRun: false }), /is not an element of board/);
  assert.equal(fake.emitted.length, 0);
});

test('trash_elements: element moved to the trash and confirmed', async () => {
  const fake = new FakeMilanote();
  const card = '1Xe000TESTCL31';
  fake.add({ id: card, elementType: 'CARD', location: { parentId: BOARD, section: 'CANVAS', position: { x: 1, y: 1 } }, content: {} });
  const res = await makeMilanote(fake).trashElements({ boardId: BOARD, elementIds: [card], dryRun: false });
  assert.deepEqual(res.trashed, [card]);
  assert.equal(fake.els.get(card)?.location?.section, 'TRASH');
});

test('edit_note append: text appended, versions passed like the web client', async () => {
  const fake = new FakeMilanote();
  const card = '1Xe000TESTCL40';
  fake.add({
    id: card,
    elementType: 'CARD',
    location: { parentId: BOARD, section: 'CANVAS', position: { x: 1, y: 1 } },
    content: { textContent: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Before' }] }] } },
    meta: { versionId: 'abc-7' },
  });
  const res = await makeMilanote(fake).editNote({ boardId: BOARD, elementId: card, body: 'After', mode: 'append', dryRun: false });
  assert.equal(res.element?.text, 'Before\nAfter');
  const update = (fake.emitted[0]!.updates as { meta: { modifiedVersionId: string; versionId: string } }[])[0]!;
  assert.equal(update.meta.modifiedVersionId, 'abc-7');
  assert.match(update.meta.versionId, /-\d+$/);
});

test('edit_note refuses what is not a note', async () => {
  const fake = new FakeMilanote();
  await assert.rejects(makeMilanote(fake).editNote({ boardId: BOARD, elementId: BOARD, body: 'x', mode: 'replace', dryRun: false }), MilanoteError);
});

test('set_tasks_done: task checked and confirmed; a task from another board is refused', async () => {
  const fake = new FakeMilanote();
  const list = '1Xe000TESTCL50';
  const task = '1Xe000TESTCL51';
  fake.add({ id: list, elementType: 'TASK_LIST', location: { parentId: BOARD, section: 'CANVAS', position: { x: 1, y: 1 } }, content: { title: 'L' } });
  fake.add({ id: task, elementType: 'TASK', location: { parentId: list, section: 'INBOX', position: { index: 0, score: 0 } }, content: { isComplete: false } });
  const mn = makeMilanote(fake);
  const res = await mn.setTasksDone({ boardId: BOARD, taskIds: [task], done: true, dryRun: false });
  assert.deepEqual(res.tasks, [{ id: task, done: true }]);
  assert.equal(fake.els.get(task)?.content.isComplete, true);
  await assert.rejects(mn.setTasksDone({ boardId: OTHER_BOARD, taskIds: [task], done: true, dryRun: false }), /is not a task/);
});

test('get_board accepts the board URL; returns the tasks of a list with their state', async () => {
  const fake = new FakeMilanote();
  const list = '1Xe000TESTCL60';
  fake.add({ id: list, elementType: 'TASK_LIST', location: { parentId: BOARD, section: 'CANVAS', position: { x: 1, y: 1 } }, content: { title: 'L' } });
  fake.add({ id: '1Xe000TESTCL61', elementType: 'TASK', location: { parentId: list, section: 'INBOX', position: { index: 1 } }, content: { isComplete: true, completed: false, textContent: 'two' } });
  fake.add({ id: '1Xe000TESTCL62', elementType: 'TASK', location: { parentId: list, section: 'INBOX', position: { index: 0 } }, content: { isComplete: false, completed: true, textContent: 'one' } });
  const res = await makeMilanote(fake).getBoard(`https://app.milanote.com/${BOARD}/mcp-test?p=abc`);
  const l = res.elements.find((e) => e.id === list);
  assert.deepEqual(l?.tasks, [
    { id: '1Xe000TESTCL62', text: 'one', done: false },
    { id: '1Xe000TESTCL61', text: 'two', done: true },
  ]);
  await assert.rejects(makeMilanote(fake).getBoard('https://evil.example/1Xe000TESTCL02'), /Invalid/);
});

test('session_status without a session: no exception, message with the steps to follow', async () => {
  const mn = new Milanote(SETTINGS, {
    current: () => {
      throw new MilanoteError('No Milanote session: run "npm run session"');
    },
    invalidate: () => {},
  });
  const s = await mn.sessionStatus({ check: true });
  assert.equal(s.configured, false);
  assert.match(s.error ?? '', /npm run session/);
});

test('export: output_path .md only, no overwrite unless overwrite', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'milanote-mcp-test-'));
  try {
    await assert.rejects(writeMarkdownFile(path.join(dir, 'a.txt'), 'x', false), /\.md/);
    const f = path.join(dir, 'sub', 'a.md');
    await writeMarkdownFile(f, 'one', false);
    await assert.rejects(writeMarkdownFile(f, 'two', false), /already exists/);
    await writeMarkdownFile(f, 'two', true);
    assert.equal(fs.readFileSync(f, 'utf8'), 'two');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('trash: list_trash keeps only this board; restore_elements puts the element back at its original location', async () => {
  const fake = new FakeMilanote();
  const card = '1Xe000TESTCL70';
  const other = '1Xe000TESTCL71';
  const at = { parentId: BOARD, section: 'CANVAS', position: { x: 25, y: 40, score: 65536 } };
  fake.add({ id: card, elementType: 'CARD', location: at, content: { textContent: 'to restore' } });
  fake.add({ id: other, elementType: 'CARD', location: { parentId: OTHER_BOARD, section: 'CANVAS', position: { x: 1, y: 1 } }, content: {} });
  const mn = makeMilanote(fake);
  await mn.trashElements({ boardId: BOARD, elementIds: [card], dryRun: false });
  await mn.trashElements({ boardId: OTHER_BOARD, elementIds: [other], dryRun: false });
  const list = await mn.listTrash({ boardId: BOARD, limit: 10 });
  assert.deepEqual(list.items.map((i) => i.id), [card]);
  assert.equal(list.items[0]!.restoreTo, BOARD);
  const res = await mn.restoreElements({ boardId: BOARD, elementIds: [card], dryRun: false });
  assert.deepEqual(res.restored, [{ id: card, parentId: BOARD, section: 'CANVAS' }]);
  assert.deepEqual(fake.els.get(card)?.location, at);
  const move = fake.emitted.at(-1)!;
  assert.equal(move.moveOperation, 'DROP');
  await assert.rejects(mn.restoreElements({ boardId: BOARD, elementIds: [other], dryRun: false }), /not in the trash/);
});

test('move_elements: column (end of list), other board ("Unsorted"), back onto the canvas', async () => {
  const fake = new FakeMilanote();
  const col = '1Xe000TESTCL80';
  const inCol = '1Xe000TESTCL81';
  const card = '1Xe000TESTCL82';
  fake.add({ id: col, elementType: 'COLUMN', location: { parentId: BOARD, section: 'CANVAS', position: { x: 60, y: 0 } }, content: { title: 'C' } });
  fake.add({ id: inCol, elementType: 'CARD', location: { parentId: col, section: 'INBOX', position: { index: 0, score: 0 } }, content: {} });
  fake.add({ id: card, elementType: 'CARD', location: { parentId: BOARD, section: 'CANVAS', position: { x: 1, y: 1 } }, content: {} });
  const mn = makeMilanote(fake);

  await mn.moveElements({ boardId: BOARD, elementIds: [card], columnId: col, dryRun: false });
  assert.deepEqual(fake.els.get(card)?.location, { parentId: col, section: 'INBOX', position: { index: 1, score: 65536 } });

  await mn.moveElements({ boardId: BOARD, elementIds: [card], targetBoardId: OTHER_BOARD, dryRun: false });
  assert.equal(fake.els.get(card)?.location?.parentId, OTHER_BOARD);
  assert.equal(fake.els.get(card)?.location?.section, 'INBOX');
  assert.deepEqual(fake.emitted.at(-1)!.channels, [OTHER_BOARD, BOARD]);

  await mn.moveElements({ boardId: BOARD, elementIds: [inCol], dryRun: false });
  assert.equal(fake.els.get(inCol)?.location?.section, 'CANVAS');
  await assert.rejects(mn.moveElements({ boardId: BOARD, elementIds: [inCol], dryRun: false }), /already on the canvas/);
  await assert.rejects(mn.moveElements({ boardId: BOARD, elementIds: [inCol], columnId: card, dryRun: false }), /not a column/);
});

test('create_column: titled column, confirmed', async () => {
  const fake = new FakeMilanote();
  const res = await makeMilanote(fake).createColumn({ boardId: BOARD, title: 'To do', dryRun: false });
  assert.equal(res.element?.type, 'COLUMN');
  assert.equal(res.element?.title, 'To do');
  assert.deepEqual(fake.emitted.map((a) => a.type), ['ELEMENT_CREATE', 'ELEMENT_UPDATE']);
});
