import { createMcp } from './opt-lib.mjs';
const m = createMcp(process.cwd());
await m.init();

console.log('=== wix_browser_status ===');
const s = await m.call('wix_browser_status', {});
console.log(s.isError ? 'ERR ' + s.text.slice(0, 400) : JSON.stringify(s.data, null, 1).slice(0, 1500));

console.log('\n=== wix_browser_capabilities ===');
const c = await m.call('wix_browser_capabilities', {});
console.log(c.isError ? 'ERR ' + c.text.slice(0, 400) : JSON.stringify(c.data, null, 1).slice(0, 1500));

m.close(); process.exit(0);
