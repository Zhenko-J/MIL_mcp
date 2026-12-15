import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boardContent, listBoards, nextCanvasPosition } from '../src/board.js';
import { ElementsResponseSchema } from '../src/schema/element.js';
import { fixture, ROOT_ID, TEST_BOARD_ID } from './helpers.js';

const home = ElementsResponseSchema.parse(fixture('rest-boards-home.json'));
const testBoard = ElementsResponseSchema.parse(fixture('rest-board-mcp-test.json'));

test('captured REST responses pass the schemas', () => {
  for (const f of ['rest-boards-home.json', 'rest-board-mcp-test.json', 'rest-elements-batch.json']) {
    assert.doesNotThrow(() => ElementsResponseSchema.parse(fixture(f)), f);
  }
});

test('text positions: converted or ignored, the board stays readable (case seen on a real board)', () => {
  const resp = ElementsResponseSchema.parse({
    elements: {
      [TEST_BOARD_ID]: { id: TEST_BOARD_ID, elementType: 'BOARD', content: { title: 'MCP-TEST' } },
      '1WCm6Y1UWWGU6b': {
        id: '1WCm6Y1UWWGU6b', elementType: 'CARD', content: {},
        location: { parentId: TEST_BOARD_ID, section: 'CANVAS', position: { x: '120', y: '-35.5', score: 65536 } },
      },
      '1WCm6K1UWWGU69': {
        id: '1WCm6K1UWWGU69', elementType: 'CARD', content: {},
        location: { parentId: TEST_BOARD_ID, section: 'CANVAS', position: { x: 'abc', y: '', index: null } },
      },
    },
  });
  const a = resp.elements['1WCm6Y1UWWGU6b']?.location?.position;
  assert.equal(a?.x, 120);
  assert.equal(a?.y, -35.5);
  assert.equal(a?.score, 65536);
  const b = resp.elements['1WCm6K1UWWGU69']?.location?.position;
  assert.equal(b?.x, undefined);
  assert.equal(b?.y, undefined);
  assert.equal(b?.index, undefined);
  assert.equal(boardContent(resp, TEST_BOARD_ID).elements.length, 2);
  assert.doesNotThrow(() => nextCanvasPosition(resp, TEST_BOARD_ID));
});

test('get_board: notes, links and images of the test board', () => {
  const { board, elements } = boardContent(testBoard, TEST_BOARD_ID);
  assert.equal(board?.type, 'BOARD');
  assert.deepEqual(
    elements.map((e) => [e.type, e.section]),
    [['LINK', 'CANVAS'], ['CARD', 'CANVAS'], ['IMAGE', 'INBOX']],
  );
  const [link, card, image] = elements;
  assert.equal(link?.url, 'https://example.com');
  assert.equal(link?.title, 'Example Domain');
  assert.equal(card?.text, 'Titre test MCP\nTexte de test gras fin.');
  assert.match(image?.imageUrl ?? '', /^https:\/\/app\.milanote\.com\/media\/.+\.png$/);
});

test('list_boards: boards and aliases stored in the columns of the home board', () => {
  const boards = listBoards(home, ROOT_ID);
  assert.ok(boards.length > 0);
  assert.ok(boards.every((b) => b.column !== undefined), 'all boards of the fixture are in columns');
  const alias = boards.find((b) => b.isAlias);
  assert.ok(alias, 'at least one alias');
  assert.equal(listBoards(home, ROOT_ID).some((b) => b.id === ROOT_ID), false, 'the board itself is excluded');
});

test('nextCanvasPosition places the element below the existing elements', () => {
  const pos = nextCanvasPosition(testBoard, TEST_BOARD_ID);
  assert.equal(pos.x, 25);
  assert.equal(pos.y, 40 + 27 + 3); // lowest note at y=40, estimated height 27, margin 3 (the INBOX image does not count)
  assert.equal(pos.score, 131072 + 65536);
});
