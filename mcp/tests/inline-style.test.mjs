import test from 'node:test';
import assert from 'node:assert/strict';
import { patchInlineTextStyle, readInlineTextStyle } from '../lib/inline-style.mjs';

const RICH = '<h2 class="font_2" style="font-size:32px; line-height:1.12em"><span style="color:#122d47; font-family:arial,sans-serif; font-size:32px; font-weight:700">The Problem</span></h2>';

test('内联字体就地改写，不新增重复声明', () => {
  const r = patchInlineTextStyle(RICH, { fontFamily: 'georgia,serif' });
  assert.equal(r.changed, true);
  assert.equal(r.props.includes('font-family'), true);
  assert.equal(readInlineTextStyle(r.html, 'fontFamily'), 'georgia,serif');
  // 不应产生两个 font-family
  assert.equal((r.html.match(/font-family/gi) || []).length, 1);
});

test('颜色与字号同时改写', () => {
  const r = patchInlineTextStyle(RICH, { color: '#0C2440', fontSize: '34px' });
  assert.equal(readInlineTextStyle(r.html, 'color'), '#0C2440');
  assert.equal(readInlineTextStyle(r.html, 'fontSize'), '34px');
  // h2 与 span 都带 font-size，两处都应更新
  assert.equal((r.html.match(/font-size:34px/gi) || []).length, 2);
});

test('幂等：重复应用同一补丁不再变化', () => {
  const a = patchInlineTextStyle(RICH, { fontFamily: 'georgia,serif' }).html;
  const b = patchInlineTextStyle(a, { fontFamily: 'georgia,serif' });
  assert.equal(b.changed, false);
  assert.equal(b.html, a);
});

test('text-align 只写到块级元素，不落到 span', () => {
  const r = patchInlineTextStyle(RICH, { textAlign: 'center' });
  assert.match(r.html, /<h2[^>]*text-align:center/);
  const span = r.html.match(/<span[^>]*>/i)[0];
  assert.equal(/text-align/.test(span), false);
});

test('完全没有 style 属性时补一个', () => {
  const r = patchInlineTextStyle('<p>hello</p>', { fontFamily: 'georgia,serif' });
  assert.equal(r.changed, true);
  assert.equal(readInlineTextStyle(r.html, 'fontFamily'), 'georgia,serif');
});

test('空 HTML 或空补丁原样返回', () => {
  assert.equal(patchInlineTextStyle('', { color: '#000' }).changed, false);
  assert.equal(patchInlineTextStyle(RICH, {}).changed, false);
  assert.equal(patchInlineTextStyle(RICH, { color: undefined }).changed, false);
});

test('未映射的属性（如布局类）不写进文字 HTML', () => {
  const r = patchInlineTextStyle(RICH, { backgroundColor: '#fff', display: 'flex' });
  assert.equal(r.changed, false);
  assert.equal(r.html, RICH);
});
