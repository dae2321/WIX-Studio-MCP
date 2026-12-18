import { createMcp } from './opt-lib.mjs';
const m = createMcp(process.cwd());
await m.init();
console.log('=== wix_start_here ===');
const st = await m.call('wix_start_here', {});
console.log(st.isError ? 'ERR ' + st.text.slice(0, 300) : JSON.stringify(st.data, null, 1).slice(0, 700));

const boot = await m.call('wix_bootstrap', {
  editorUrl: process.env.WIX_EDITOR_URL || 'https://example.editor.wix.com/studio/PAGE_ID?metaSiteId=SITE_ID',
  siteId: process.env.WIX_SITE_ID || 'SITE_ID'
});
console.log('\n=== bootstrap ===');
console.log(boot.isError ? 'ERR ' + boot.text.slice(0, 300) : JSON.stringify(boot.data));

const env = await m.call('wix_environment_probe', {});
console.log('\n=== environment ===');
console.log(env.isError ? 'ERR' : JSON.stringify(env.data, null, 1).slice(0, 800));
m.close(); process.exit(0);
