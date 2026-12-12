import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { ROOT, STATE_DIR, VERSION } from "./lib/paths.mjs";

const [action, configFile, baselineFile] = process.argv.slice(2);
if (!["capture", "compare", "save-verify", "verify-reload"].includes(action) || !configFile || (action === "compare" && !baselineFile)) {
  console.error("Usage: npm run audit -- capture|compare|save-verify|verify-reload config.json [baseline.json]");
  process.exit(2);
}
const config = JSON.parse(await readFile(configFile, "utf8"));
const ids = config.sectionIds;
const widths = config.widths ?? [390, 750, 768, 1440];
if (!Array.isArray(ids) || !ids.length || ids.length > 12 ||
    new Set(ids).size !== ids.length || ids.some(id => typeof id !== "string" || !/^comp-[\w-]+$/.test(id)) ||
    !Array.isArray(widths) || !widths.length || widths.length > 8 ||
    new Set(widths).size !== widths.length || widths.some(w => !Number.isInteger(w) || w < 320 || w > 2200)) {
  throw new Error("Specify 1–12 unique sectionIds and 1–8 unique widths between 320 and 2200.");
}
const target = new URL(config.editorUrl);
const siteId = target.searchParams.get("metaSiteId");
if (!target.hostname.endsWith(".editor.wix.com") || !target.pathname.startsWith("/studio/") || !siteId || !config.pageId) {
  throw new Error("editorUrl must identify a Wix Studio site and pageId must be set.");
}
const baseline = baselineFile ? JSON.parse(await readFile(baselineFile, "utf8")) : null;
const identity = { siteId, pageId: config.pageId, ids, widths };
if (baseline && JSON.stringify(identity) !== JSON.stringify(baseline.identity)) throw new Error("Baseline scope differs from this site, page, sections or widths.");

const dir = path.join(STATE_DIR, "audits", randomUUID());
await mkdir(dir, { recursive: true });
const client = new Client({ name: "wix-layout-audit", version: VERSION });
await client.connect(new StdioClientTransport({
  command: process.execPath, args: [path.join(ROOT, "server.js")], cwd: ROOT,
  env: { ...process.env, WIX_EDITOR_URL: target.href }
}));

async function call(name, args = {}) {
  const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 100000 });
  const message = result.content[0]?.text;
  if (result.isError) throw new Error(name + ": " + message);
  return JSON.parse(message);
}

async function assertTarget() {
  const status = await call("wix_status");
  if (new URL(status.editorUrl).searchParams.get("metaSiteId") !== siteId || status.currentPageId !== config.pageId) {
    throw new Error("Editor is on a different site or page. Select the configured page before continuing.");
  }
}

const measureCode = `
const ids = ${JSON.stringify(ids)};
const all = new Map([...document.querySelectorAll("main > section")].map(e => [e.id,e]));
const rect = e => e.getBoundingClientRect();
const round = Math.round;
const overlaps = (a,b) => Math.min(a.right,b.right)-Math.max(a.left,b.left)>3 && Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>3;
const sections = ids.map(id => {
  const s=all.get(id);
  if (!s) return {id,missing:true};
  const box=rect(s);
  const visible=e=>rect(e).width>0&&rect(e).height>0&&getComputedStyle(e).visibility!=="hidden";
  const nodes=[...s.querySelectorAll("h1,h2,h3,h4,p,a,button")].filter(e=>visible(e)&&e.innerText.trim());
  const headline=nodes.find(e=>/^H[1-4]$/.test(e.tagName));
  const bg=s.querySelector('[data-hook="bgLayers"]');
  const buttons=nodes.filter(e=>e.matches("a,button")).map(e=>{
    const label=e.querySelector('[data-testid="stylablebutton-label"],span')||e;
    const range=document.createRange(); range.selectNodeContents(label);
    const t=range.getBoundingClientRect(),b=rect(e);
    return {text:e.innerText.trim(),href:e.getAttribute("href"),width:round(b.width),
      left:round(t.left-b.left),right:round(b.right-t.right)};
  });
  return {id,width:round(box.width),height:round(box.height),heading:headline ? {
    text:headline.innerText, top:round(rect(headline).top-box.top), align:getComputedStyle(headline).textAlign
  }:null,background:bg ? [getComputedStyle(bg).backgroundSize,getComputedStyle(bg).backgroundPosition] : null,
  overlaps:nodes.flatMap((a,i)=>nodes.slice(i+1).filter(b=>!a.contains(b)&&!b.contains(a)&&overlaps(rect(a),rect(b))).map(b=>[a.innerText.trim().slice(0,48),b.innerText.trim().slice(0,48)])),
  buttons};
});
return {width:innerWidth,documentWidth:document.documentElement.scrollWidth,sections};
`;

async function capture(label) {
  const frames = [];
  for (const width of widths) {
    const size = await call("wix_set_canvas", { canvasWidth: width });
    await assertTarget();
    const report = await call("wix_eval", { code: measureCode });
    if (!size.converged || report.width !== width) throw new Error("Requested " + width + ", measured " + report.width);
    for (const section of report.sections) {
      if (section.missing) throw new Error("Section does not exist on the target page: " + section.id);
      if (config.screenshots !== false && section.height > 0) {
        const image = await call("wix_shot_section", { componentId: section.id, padding: 0 });
        if (image.canvasWidth !== width) throw new Error("Canvas changed while capturing " + section.id);
        section.screenshot = image.file;
      }
    }
    frames.push(report);
  }
  const result = { identity, frames };
  const file = path.join(dir, label + ".json");
  await writeFile(file, JSON.stringify(result, null, 2));
  return { file, result };
}

function diff(before, after) {
  return after.frames.flatMap((frame, index) => frame.sections.map((section, i) => {
    const old = before.frames[index].sections[i];
    const fields = Object.keys(section).filter(key => key !== "screenshot" &&
      JSON.stringify(old[key]) !== JSON.stringify(section[key]));
    return { width: frame.width, id: section.id, fields, before: old, after: section };
  }));
}

async function persisted() {
  const css = await call("wix_eval", { code: `
    const w=ds.wixCode.fileSystem;
    const root=w.getRoots().styles;
    const f=root&&Object.values(await w.getChildren(root)).find(x=>x.name==="global.css");
    return {content:f?String(await w.readFile(f)):null};
  ` });
  const layouts = [];
  for (const id of ids) layouts.push(await call("wix_get_breakpoint_layout", { componentId: id }));
  return { cssHash: createHash("sha256").update(JSON.stringify(css.content)).digest("hex"), layouts };
}

try {
  await assertTarget();
  const current = await capture(action.endsWith("verify") || action === "verify-reload" ? "before-reload" : "current");
  if (action === "capture") {
    console.log(JSON.stringify({ baseline: current.file, frames: current.result.frames }, null, 2));
  } else if (action === "compare") {
    const report = { baseline: path.resolve(baselineFile), current: current.file, sections: diff(baseline, current.result) };
    await writeFile(path.join(dir, "comparison.json"), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
  } else {
    const before = await persisted();
    if (action === "save-verify") await call("wix_save");
    await call("wix_reopen_editor", { reload: true });
    await assertTarget();
    const after = await persisted();
    const reloaded = await capture("after-reload");
    const sections = diff(current.result, reloaded.result);
    const changedLayouts = ids.filter((id, index) => JSON.stringify(before.layouts[index]) !== JSON.stringify(after.layouts[index]));
    const changedCss = before.cssHash !== after.cssHash;
    const verified = !changedLayouts.length && !changedCss && sections.every(s => !s.fields.length);
    const report = { verified, saveRequested: action === "save-verify", changedLayouts, changedCss, sections, before: current.file, after: reloaded.file };
    await writeFile(path.join(dir, "persistence.json"), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    if (!verified) process.exitCode = 1;
  }
} finally {
  await client.close();
}
