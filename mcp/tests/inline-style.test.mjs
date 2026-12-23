import test from 'node:test';
import assert from 'node:assert/strict';
import { patchInlineTextStyle, readInlineTextStyle, textStylePropsFromHtml } from '../lib/inline-style.mjs';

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

// 2026-12-23：组件级 style 镜像（防止编辑器白名单重写 html 后样式丢失）
test('内联 font 简写解析成组件级 style props', () => {
  const o = textStylePropsFromHtml('<h2 style="font:700 clamp(25px,3.3vw,30px)/1.21 Georgia,serif;color:#222;text-align:center">Title</h2>');
  assert.deepEqual(o, {
    fontSize: 'clamp(25px,3.3vw,30px)', lineHeight: '1.21em', fontFamily: 'Georgia,serif',
    fontWeight: '700', color: '#222', textAlign: 'center'
  });
});

test('逐项声明的 kebab 属性也能镜像，无单位 line-height 补 em', () => {
  const o = textStylePropsFromHtml('<p style="font-size:12px;line-height:1.5;font-family:Arial,sans-serif;font-weight:bold;letter-spacing:2px;text-transform:uppercase;color:#a13b43">x</p>');
  assert.deepEqual(o, {
    fontSize: '12px', lineHeight: '1.5em', fontFamily: 'Arial,sans-serif',
    fontWeight: '700', color: '#a13b43', letterSpacing: '2px', textTransform: 'uppercase'
  });
});

test('无字号 / 卡片组 / 纯文本不镜像', () => {
  assert.deepEqual(textStylePropsFromHtml('<p style="margin:0"><a href="#">link</a></p>'), {});
  assert.deepEqual(textStylePropsFromHtml('<div style="border:1px solid #ccc">card</div>'), {});
  assert.deepEqual(textStylePropsFromHtml('<p>plain</p>'), {});
  assert.deepEqual(textStylePropsFromHtml('<p style="font-size:16px;color:#222"><img src="x"></p>'), {});
});
