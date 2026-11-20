// Types a Claude Code slash command into another Claude tab and presses Enter, for the commands that run only when typed
// (a message in the inbox cannot run them). Only these two:
//   node tab-cmd.mjs <tab title|#n> compact [focus text] [--wait <seconds>] [--port 9222]
//   node tab-cmd.mjs <tab title|#n> rename <new name> [--wait <seconds>] [--port 9222]
// The tab is found as tab-say finds it (exact title, else the one title that contains it; #n is the side-bar number),
// among Claude tabs only. It is typed only into a Claude that waits idle, asks nothing (no menu, permission or question),
// is not compacting, and has nothing typed in its box; it waits for that up to --wait seconds (default 120, 0: no wait).
// It refuses the caller's own tab. With several Tabby windows it looks in the caller's window first, then in the others.
// Exit 0 when typed, 1 when refused or timed out (the reason on stderr), 2 when the DevTools port is closed.
import { callerPage, tabbyPages, evaluateIn } from './tabby-window.mjs';

// Only --wait and --port are options; every other word (one starting with -- too) is the tab, the command or its text.
const argv = process.argv.slice(2);
const opts = {};
const words = [];
for (let i = 0; i < argv.length; i++) {
  const m = argv[i].match(/^--(wait|port)(?:=(.*))?$/);
  if (m) opts[m[1]] = m[2] ?? argv[++i] ?? '';
  else words.push(argv[i]);
}
const [tab, command, ...rest] = words;
const arg = rest.join(' ');
const wait = /^\d+(\.\d+)?$/.test(opts.wait ?? '120') ? Number(opts.wait ?? 120) * 1000 : NaN;
if (!tab || !['compact', 'rename'].includes(command) || (command === 'rename' && !arg) || !(wait >= 0) || opts.port === '') {
  console.error('tab-cmd: usage: node tab-cmd.mjs <tab title|#n> compact [focus text] | rename <new name> [--wait <seconds>] [--port 9222]');
  process.exit(1);
}
const port = opts.port ?? '9222';

const { page } = await callerPage(port);
if (!page) {
  console.error(`tab-cmd: no DevTools port ${port} — start Tabby with --remote-debugging-port=${port}`);
  process.exit(2);
}
const others = (await tabbyPages(port) ?? []).filter((p) => p.id !== page.id);
const call = (ms) => `window.__tabbyGroups?.slash
  ? window.__tabbyGroups.slash(${JSON.stringify(tab)}, ${JSON.stringify(command)}, ${JSON.stringify(arg)}, { caller: ${process.pid}, wait: ${ms} })
  : { ok: false, why: 'the tabby-groups Tabby plugin is not loaded, or too old for slash commands' }`;

let result;
for (const p of [page, ...others]) {
  result = await evaluateIn(p, call(wait));
  // Only "no tab here" moves on to the next window; any other refusal is final.
  if (result?.ok || !/^no tab matches/.test(result?.why ?? '')) break;
}
if (!result?.ok) {
  console.error('tab-cmd: ' + (result?.why ?? 'no answer from Tabby'));
  process.exit(1);
}
console.log(`tab-cmd: typed "${result.typed}" into "${result.tab}"`);
