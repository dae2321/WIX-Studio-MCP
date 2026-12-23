import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {fileURLToPath} from 'node:url';
import fs from 'node:fs';
import path from 'node:path';

// 用法：
//   node cli.mjs list
//   node cli.mjs schema <工具名>
//   node cli.mjs call <工具名> [input.json | 内联 JSON | -（stdin）]
//   node cli.mjs call wix_eval <script.js | 直接写 JS 文件路径> [--out result.json]
//   node cli.mjs call wix_eval --raw 'return 1' [--out result.json]
//   node cli.mjs batch <jobs.json | 内联 JSON | -> [--out result.jsonl]
//
// 参数既可以是文件路径（含 @file 形式），也可以是内联 JSON：省掉每次 call 都要新建临时文件。
// wix_eval 另外支持直接传 .js/.mjs/.cjs/.txt 文件（自动包成 {code}），
// 避免在 PowerShell 里对长 JS 代码做 JSON 转义；--out 把结果落盘，终端只打印字节数。

const argv = process.argv.slice(2);
const flags = {};
const pos = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--out' || a === '-o') { flags.out = argv[++i]; continue; }
  if (a === '--stdin') { flags.stdin = true; continue; }
  if (a === '--raw') { flags.raw = true; continue; }
  pos.push(a);
}
let [cmd = 'list', name, arg] = pos;

const fail = (msg) => { throw Error(msg); };
const stripBom = (s) => String(s || '').replace(/^\uFEFF/, '');
const readStdin = () => stripBom(fs.readFileSync(0, 'utf8'));

const parseJson = (text, label) => {
  try { return JSON.parse(text); }
  catch (e) { fail((label || '输入') + ' 不是合法 JSON：' + e.message); }
};

const readArgs = (raw, tool) => {
  // stdin：call <tool> - / --stdin / 没给参数时均从管道读取
  if (flags.stdin || raw === '-' || (raw === undefined && !process.stdin.isTTY)) {
    const s = readStdin().trim();
    if (!s) return {};
    if (s.startsWith('{') || s.startsWith('[')) return parseJson(s, 'stdin');
    if (tool === 'wix_eval') return { code: s };
    return parseJson(s, 'stdin');
  }
  if (raw === undefined) return {};
  let s = stripBom(raw).trim();
  if (s.startsWith('@')) s = s.slice(1).trim();
  if (flags.raw) {
    const code = fs.existsSync(s) ? fs.readFileSync(s, 'utf8') : raw;
    if (tool !== 'wix_eval') fail('--raw 只支持 wix_eval');
    return { code };
  }
  if (s.startsWith('{') || s.startsWith('[')) return parseJson(s, '内联 JSON');
  if (fs.existsSync(s)) {
    const text = stripBom(fs.readFileSync(s, 'utf8'));
    if (tool === 'wix_eval' && /\.(js|mjs|cjs|txt)$/i.test(s)) return { code: text };
    return parseJson(text, s);
  }
  if (tool === 'wix_eval') return { code: raw };
  fail('找不到参数文件，也不是内联 JSON：' + raw);
};

const emit = (text) => {
  const out = text.endsWith('\n') ? text : text + '\n';
  if (flags.out) {
    const file = path.resolve(flags.out);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, out, 'utf8');
    console.log(JSON.stringify({ savedTo: file, bytes: Buffer.byteLength(out), chars: out.length }));
  } else {
    process.stdout.write(out);
  }
};

const client = new Client({ name: 'studio-local', version: '2.4.0' });
try {
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('server.js', import.meta.url))],
    env: process.env,
    stderr: 'inherit'
  }));
  const { tools } = await client.listTools();
  if (cmd === 'list') {
    emit(JSON.stringify({ count: tools.length, tools: tools.map(t => t.name) }, null, 2));
  } else if (cmd === 'batch') {
    const input = name === '-' ? parseJson(readStdin(), 'stdin') : readArgs(name);
    if (!Array.isArray(input) || !input.length || input.length > 100) fail('需要 1–100 个操作');
    for (const x of input) {
      if (!tools.some(t => t.name === x.name) || !/^wix_/.test(x.name) || /publish|delete|remove|official_call|eval|set_config|restore/.test(x.name)) {
        fail('批处理不支持 ' + x.name);
      }
    }
    const lines = [];
    for (const [i, x] of input.entries()) {
      const r = await client.callTool({ name: x.name, arguments: x.args || {} }, undefined, { timeout: 600000 });
      const content = r.content.filter(c => c.type === 'text').map(c => c.text).join('\n');
      let result;
      try { result = JSON.parse(content); } catch { result = content; }
      const stopped = !!(r.isError || result?.blocked || result?.verified === false && !result?.dryRun || result?.verifiedPanel === false && !x.args?.dryRun || result?.failed?.length || result?.unresolved?.length);
      lines.push(JSON.stringify({ index: i, name: x.name, stopped, result }));
      if (stopped) { process.exitCode = 1; break; }
    }
    emit(lines.join('\n'));
  } else if (cmd === 'schema') {
    const tool = tools.find(t => t.name === name);
    if (!tool) fail('未知工具 ' + name);
    emit(JSON.stringify(tool, null, 2));
  } else if (cmd === 'call') {
    const tool = tools.find(t => t.name === name);
    if (!tool) fail('未知工具 ' + name);
    const rawArg = pos.slice(2).join(' ');
    const args = readArgs(rawArg === '' ? undefined : rawArg, name);
    const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 600000 });
    emit(result.content.map(c => c.text).join('\n'));
    if (result.isError) process.exitCode = 1;
  } else {
    fail('list | schema <tool> | call <tool> [input.json|inline-json|-|script.js] [--out file] | batch <jobs.json|inline-json|->');
  }
} finally {
  await client.close();
}