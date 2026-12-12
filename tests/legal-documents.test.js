import test from 'node:test';
import assert from 'node:assert/strict';
import { readLegalDocument } from '../src/desktop/legal-documents.js';
import { mountUpdatesAndLegal, sliceNoticeChunks } from '../src/desktop/renderer/updates-legal.js';

function createFakeElement(tag) {
  const listeners = new Map();
  const attrs = new Map();
  const el = {
    tagName: tag.toUpperCase(),
    className: '',
    type: '',
    textContent: '',
    value: '',
    checked: false,
    disabled: false,
    hidden: false,
    children: [],
    setAttribute(name, value) { attrs.set(name, String(value)); },
    getAttribute(name) { return attrs.get(name) ?? null; },
    addEventListener(type, fn) { listeners.set(type, [...(listeners.get(type) ?? []), fn]); },
    dispatch(type) { for (const fn of listeners.get(type) ?? []) fn(); },
    replaceChildren(...nodes) { this.children = [...nodes]; },
    insertBefore(node, ref) {
      const idx = this.children.indexOf(ref);
      if (idx === -1) this.children.push(node);
      else this.children.splice(idx, 0, node);
    },
    remove() {
      if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this);
    }
  };
  return el;
}

function createFakeDom(initialDoc = 'notices') {
  const ids = {
    '#automatic-updates': createFakeElement('input'),
    '#check-app-update': createFakeElement('button'),
    '#app-update-status': createFakeElement('p'),
    '#app-update-version': createFakeElement('span'),
    '#app-update-progress': createFakeElement('progress'),
    '#legal-document': createFakeElement('select'),
    '#legal-document-content': createFakeElement('div'),
    '#legal-document-status': createFakeElement('p')
  };
  ids['#legal-document'].value = initialDoc;
  return {
    ids,
    querySelector(selector) { return ids[selector] ?? null; },
    createElement(tag) {
      const el = createFakeElement(tag);
      const origInsert = el.insertBefore.bind(el);
      el.insertBefore = (node, ref) => { node.parent = el; origInsert(node, ref); };
      return el;
    }
  };
}

test('all legal documents are readable offline and document access cannot traverse the filesystem', async () => {
  for (const id of ['privacy', 'terms', 'eula', 'disclaimer', 'license', 'notices']) {
    assert.ok((await readLegalDocument(id)).length > 100, id);
  }
  for (const value of ['../../package.json', '__proto__', 'constructor', null, {}]) await assert.rejects(readLegalDocument(value));
  assert.match(await readLegalDocument('license'), /Permission is hereby granted/);
  assert.match(await readLegalDocument('eula'), /does not require separate acceptance, ban redistribution/);
  for (const id of ['privacy', 'terms', 'eula']) {
    const text = await readLegalDocument(id);
    assert.ok(text.includes('klyde.penus1101@gmail.com'));
    assert.doesNotMatch(text, /No dedicated private contact address/);
  }
});

test('sliceNoticeChunks splits large text along line boundaries without dropping content', () => {
  const lines = Array.from({ length: 40 }, (_, i) => `Notice line ${i + 1} with <script>raw</script> text`);
  const full = lines.join('\n');
  const chunks = sliceNoticeChunks(full, 250);
  assert.ok(chunks.length > 2);
  assert.equal(chunks.join('\n'), full);
  for (const chunk of chunks) assert.ok(chunk.length > 0);
});

test('mountUpdatesAndLegal paginates large notices safely with textContent', async () => {
  const dom = createFakeDom('notices');
  const content = dom.ids['#legal-document-content'];
  const origReplace = content.replaceChildren.bind(content);
  content.replaceChildren = (...nodes) => { for (const n of nodes) n.parent = content; origReplace(...nodes); };
  const origInsert = content.insertBefore.bind(content);
  content.insertBefore = (node, ref) => { node.parent = content; origInsert(node, ref); };

  const noticeText = Array.from({ length: 30 }, (_, i) => `Package ${i + 1}: <img src=x onerror=alert(1)>`).join('\n');
  const api = {
    getLegalDocument: async (id) => id === 'notices' ? noticeText : 'Privacy Policy\n\nPlain body.'
  };
  mountUpdatesAndLegal(api, dom, { noticeChunkSize: 200 });
  await new Promise(resolve => setTimeout(resolve, 10));

  assert.equal(content.getAttribute('aria-busy'), 'false');
  const loadMore = content.children.find(el => el.tagName === 'BUTTON');
  assert.ok(loadMore, 'should render a load-more button when notices span multiple chunks');
  const initialParagraphs = content.children.filter(el => el.tagName === 'P');
  assert.equal(initialParagraphs.length, 1);
  assert.ok(initialParagraphs[0].textContent.includes('<img src=x onerror=alert(1)>'));

  // Click through remaining chunks until button disappears.
  let clicks = 0;
  while (content.children.some(el => el.tagName === 'BUTTON') && clicks < 20) {
    content.children.find(el => el.tagName === 'BUTTON').dispatch('click');
    clicks += 1;
  }
  assert.ok(clicks >= 1);
  assert.equal(content.children.some(el => el.tagName === 'BUTTON'), false);
  const rendered = content.children.filter(el => el.tagName === 'P').map(el => el.textContent).join('\n');
  assert.equal(rendered, noticeText);
});
