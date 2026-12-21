// 校验文档里提到的 wix_* 工具是否都真实存在于源码中
import fs from "node:fs";
import path from "node:path";

const ROOT = process.argv[2] || process.cwd();
const server = fs.readFileSync(path.join(ROOT, "mcp/server.js"), "utf8");
const official = fs.readFileSync(path.join(ROOT, "mcp/lib/official.mjs"), "utf8");

const real = new Set();
for (const m of server.matchAll(/^server\.tool\(\s*\n?\s*['"](wix_[a-z0-9_]+)['"]/gm)) real.add(m[1]);
for (const m of official.matchAll(/"(wix_(?:auth|official)[a-z0-9_]*)"/g)) real.add(m[1]);

for (const file of ['studio','cms','library','review','workflow','production','connect','section','persistence','native-panel','preview-review']) {
  const src=fs.readFileSync(path.join(ROOT,'mcp/lib/'+file+'.mjs'),'utf8');
  for(const m of src.matchAll(/\btool\(['"](wix_[a-z0-9_]+)['"]/g))real.add(m[1]);
}
const SKIP = new Set(["node_modules", ".git", ".state", ".tmp", ".workbuddy-ai"]);
const docs = [];
const walk = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.md$/.test(e.name)) docs.push(p);
  }
};
walk(ROOT);

let problems = 0;
for (const doc of docs) {
  const text = fs.readFileSync(doc, "utf8");
  const mentioned = new Set();
  for (const m of text.matchAll(/\b(wix_[a-z0-9_]+)\b/g)) mentioned.add(m[1]);
  const missing = [...mentioned].filter((x) => !real.has(x) && !x.endsWith("_") && x!=="wix_studio");
  if (missing.length) {
    problems += missing.length;
    console.log("\n" + path.relative(ROOT, doc));
    for (const x of missing) console.log("  文档提到但源码没有: " + x);
  }
}

// 工具目录必须覆盖全部真实工具（避免新增工具后文档漏记）
const catalogPath = path.join(ROOT, "skill/references/tool-catalog.md");
const catalog = fs.existsSync(catalogPath) ? fs.readFileSync(catalogPath, "utf8") : "";
const uncatalogued = [...real].filter((x) => !new RegExp("`" + x + "`").test(catalog));
if (uncatalogued.length) {
  problems += uncatalogued.length;
  console.log("\n工具目录未收录: " + path.relative(ROOT, catalogPath));
  for (const x of uncatalogued) console.log("  未收录: " + x);
}

console.log("源码工具数:",real.size);
console.log("文档问题数: " + problems);
console.log("已扫描文档: " + docs.length);
process.exit(problems ? 1 : 0);
