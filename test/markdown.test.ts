import assert from 'node:assert/strict';
import { test } from 'node:test';
import { markdownToDoc } from '../src/text/markdown.js';
import { docToMarkdown, docToText } from '../src/text/prosemirror.js';

const key = () => 'kkkkk';

test('markdownToDoc: headings, lists, quote, inline marks, and round trip to Markdown', () => {
  const md = '# Heading\nText **bold** and *italic* with [link](https://example.com)\n\n- one\n- two\n1. first\n> quoted';
  const doc = markdownToDoc(md, key);
  assert.deepEqual(
    doc.content?.map((n) => n.type),
    ['heading', 'paragraph', 'paragraph', 'bulletList', 'orderedList', 'blockquote'],
  );
  assert.equal(doc.content?.[0]?.attrs?.level, 1);
  assert.deepEqual(doc.content?.[1]?.content, [
    { type: 'text', text: 'Text ' },
    { type: 'text', text: 'bold', marks: [{ type: 'bold' }] },
    { type: 'text', text: ' and ' },
    { type: 'text', text: 'italic', marks: [{ type: 'italic' }] },
    { type: 'text', text: ' with ' },
    { type: 'text', text: 'link', marks: [{ type: 'link', attrs: { href: 'https://example.com', target: '_blank' } }] },
  ]);
  assert.equal(doc.content?.[2]?.content, undefined, 'empty line = empty paragraph without content');
  assert.equal(doc.content?.[3]?.content?.length, 2);
  assert.equal(docToMarkdown(doc), '# Heading\n\nText **bold** and *italic* with [link](https://example.com)\n\n- one\n- two\n\n1. first\n\n> quoted');
});

test('markdownToDoc: plain text stays plain text, one line per paragraph', () => {
  const doc = markdownToDoc('Line 1\nLine 2 with 2*3 and a_b', key);
  assert.equal(docToText(doc), 'Line 1\nLine 2 with 2*3 and a_b');
  assert.ok(doc.content?.every((n) => n.type === 'paragraph'));
  assert.deepEqual(doc.content?.[0]?.attrs, { key: 'kkkkk', textAlign: 'left' });
});
