import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeEvalCode } from '../lib/eval-code.mjs';

test('纯箭头函数值：自动补调用', () => {
  const r = normalizeEvalCode('() => 1 + 1');
  assert.equal(r.mode, 'fn');
  assert.equal(r.body, 'return await (() => 1 + 1)();');
});

test('已调用的 IIFE 不再二次包裹（回归：曾报 is not a function）', () => {
  const r = normalizeEvalCode('(() => { return 2; })()');
  assert.equal(r.mode, 'called');
  // 只有一层调用括号：`(() => {...})()`，末尾不应再出现 `()()`
  assert.equal(r.body, 'return await ((() => { return 2; })());');
  assert.equal(/\)\s*\(\s*\)\s*\(\s*\)/.test(r.body), false);
});

test('async IIFE 同样不二次调用', () => {
  const r = normalizeEvalCode('(async () => { return 5; })()');
  assert.equal(r.mode, 'called');
});

test('普通函数体原样返回', () => {
  const r = normalizeEvalCode('return ds.pages.getCurrentPageId();');
  assert.equal(r.mode, 'body');
  assert.equal(r.body, 'return ds.pages.getCurrentPageId();');
});

test('function 声明形式会被调用', () => {
  const r = normalizeEvalCode('function () { return 3; }');
  assert.equal(r.mode, 'fn');
});

test('函数体内含括号与字符串时不误判为已调用', () => {
  const src = '() => { const s = "a)b"; return s.length; }';
  const r = normalizeEvalCode(src);
  assert.equal(r.mode, 'fn');
});

test('函数值带 .call(...) 视为已调用', () => {
  const r = normalizeEvalCode('(function(){ return 7; }).call(null)');
  assert.equal(r.mode, 'called');
});

test('空输入返回 null', () => {
  const r = normalizeEvalCode('   ');
  assert.equal(r.body, 'return null;');
});

test('带尾随分号的已调用 IIFE 仍识别为已调用', () => {
  const r = normalizeEvalCode('(() => { return 1; })();  ');
  assert.equal(r.mode, 'called');
});

test('表达式体箭头函数的尾随分号不影响判断', () => {
  const r = normalizeEvalCode('() => 42;');
  assert.equal(r.mode, 'fn');
});
