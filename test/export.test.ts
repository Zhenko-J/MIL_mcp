import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boardToMarkdown } from '../src/export/markdown.js';
import { ElementsResponseSchema } from '../src/schema/element.js';
import { docToMarkdown } from '../src/text/prosemirror.js';
import { fixture, ROOT_ID, TEST_BOARD_ID } from './helpers.js';

const home = ElementsResponseSchema.parse(fixture('rest-boards-home.json'));
const testBoard = ElementsResponseSchema.parse(fixture('rest-board-mcp-test.json'));

test('boardToMarkdown: the test board (link, note in bold, image in "Unsorted")', () => {
  const md = boardToMarkdown(TEST_BOARD_ID, { boards: new Map([[TEST_BOARD_ID, testBoard]]), depth: 0 });
  assert.match(md, /^# MCP-TEST\n/);
  assert.match(md, /\[Example Domain\]\(https:\/\/example\.com\)/);
  assert.match(md, /Titre test MCP\n\nTexte de test \*\*gras\*\* fin\./);
  assert.match(md, /## Unsorted\n\n!\[mcp-test-image\.png\]\(https:\/\/app\.milanote\.com\/media\/.+\.png\)/);
});

test('boardToMarkdown: anonymized home, columns rendered as headings, sub-boards mentioned', () => {
  const shallow = boardToMarkdown(ROOT_ID, { boards: new Map([[ROOT_ID, home]]), depth: 0 });
  assert.match(shallow, /^# <title>\n/);
  assert.match(shallow, /^## <title>$/m, 'at least one column rendered as a heading');
  assert.match(shallow, /📋 \*\*[^*]+\*\* \(board 1Xe000TESTCL0[a-z]\)/, 'sub-boards mentioned with their id');
});

test('boardToMarkdown: a sub-board is expanded with depth > 0, mentioned otherwise', () => {
  const parentId = '1Xe000TESTCL00';
  const parent = ElementsResponseSchema.parse({
    elements: {
      [parentId]: { id: parentId, elementType: 'BOARD', content: { title: 'Parent' } },
      [TEST_BOARD_ID]: {
        id: TEST_BOARD_ID,
        elementType: 'BOARD',
        content: { title: 'MCP-TEST' },
        location: { parentId, section: 'CANVAS', position: { x: 0, y: 0 } },
      },
    },
  });
  const boards = new Map([[parentId, parent], [TEST_BOARD_ID, testBoard]]);
  assert.match(boardToMarkdown(parentId, { boards, depth: 0 }), /📋 \*\*MCP-TEST\*\* \(board 1Xe000TESTCL02\)/);
  const deep = boardToMarkdown(parentId, { boards, depth: 1 });
  assert.match(deep, /^## MCP-TEST$/m, 'sub-board expanded one level lower');
  assert.match(deep, /\[Example Domain\]/);
  assert.match(deep, /^### Unsorted$/m);
});

test('docToMarkdown: headings, lists, quote, links and Draft.js text', () => {
  const doc = {
    type: 'doc',
    content: [
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Heading' }] },
      { type: 'bulletList', content: [
        { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'one' }] }] },
        { type: 'listItem', content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'two' }] },
          { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'two-a' }] }] }] },
        ] },
      ] },
      { type: 'blockquote', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'quoted' }] }] },
      { type: 'paragraph', content: [
        { type: 'text', marks: [{ type: 'link', attrs: { href: 'https://example.com' } }, { type: 'italic' }], text: 'link' },
      ] },
    ],
  };
  assert.equal(docToMarkdown(doc), '## Heading\n\n- one\n- two\n  - two-a\n\n> quoted\n\n*[link](https://example.com)*');
  assert.equal(docToMarkdown('@@mn-draft-js:{"blocks":[{"text":"Phase"}]}'), 'Phase');
  assert.equal(docToMarkdown({ blocks: [{ text: 'a' }, { text: 'b' }] }), 'a\nb');
});
