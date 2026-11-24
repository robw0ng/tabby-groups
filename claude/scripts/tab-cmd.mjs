// Types a Claude Code slash command into another Claude tab and presses Enter, for the commands that run only when typed
// (a message in the inbox cannot run them), or puts Claude tabs to sleep and wakes them. Only these:
//   node tab-cmd.mjs <tab title|#n> compact [focus text] [--wait <seconds>] [--port 9222]
//   node tab-cmd.mjs <tab title|#n> rename <new name> [--wait <seconds>] [--port 9222]
//   node tab-cmd.mjs <tab title|#n> sleep|wake [--port 9222]
//   node tab-cmd.mjs --group <name|path> sleep|wake [--port 9222]
// The tab is found as tab-say finds it (exact title, else the one title that contains it; #n is the side-bar number),
// among Claude tabs only. compact and rename are typed only into a Claude that waits idle, asks nothing (no menu,
// permission or question), is not compacting, and shows its input box empty; they wait for that up to --wait seconds
// (default 120, 0: no wait). sleep exits Claude in each such tab (others are skipped, with the reason), keeping the tab
// with its session to resume; wake resumes it. It refuses the caller's own tab. With several Tabby windows it looks in
// the caller's window first, then in the others.
// Exit 0 when done (for sleep and wake: at least one tab, or none needed it), 1 when refused or timed out (the reason on
// stderr), 2 when the DevTools port is closed.
import { callerPage, tabbyPages, evaluateIn } from './tabby-window.mjs';

// Only --wait, --port and --group are options; every other word (one starting with -- too) is the tab, the command or
// its text.
const argv = process.argv.slice(2);
const opts = {};
const words = [];
for (let i = 0; i < argv.length; i++) {
  const m = argv[i].match(/^--(wait|port|group)(?:=(.*))?$/);
  if (m) opts[m[1]] = m[2] ?? argv[++i] ?? '';
  else words.push(argv[i]);
}
const group = opts.group;
const [tab, command, ...rest] = group !== undefined ? [null, ...words] : words;
const arg = rest.join(' ');
const wait = /^\d+(\.\d+)?$/.test(opts.wait ?? '120') ? Number(opts.wait ?? 120) * 1000 : NaN;
const sleepWake = command === 'sleep' || command === 'wake';
if ((group !== undefined ? !group || !sleepWake : !tab) || !['compact', 'rename', 'sleep', 'wake'].includes(command)
  || (command === 'rename' && !arg) || (sleepWake && arg) || !(wait >= 0) || opts.port === '') {
  console.error('tab-cmd: usage: node tab-cmd.mjs <tab title|#n> compact [focus text] | rename <new name> | sleep | wake [--wait <seconds>] [--port 9222]');
  console.error('         node tab-cmd.mjs --group <name|path> sleep | wake [--port 9222]');
  process.exit(1);
}
const port = opts.port ?? '9222';

const { page } = await callerPage(port);
if (!page) {
  console.error(`tab-cmd: no DevTools port ${port} — start Tabby with --remote-debugging-port=${port}`);
  process.exit(2);
}
const others = (await tabbyPages(port) ?? []).filter((p) => p.id !== page.id);
const tg = 'window.__tabbyGroups';
const ref = JSON.stringify(group !== undefined ? { group } : tab);
const call = sleepWake
  ? `${tg}?.${command} ? ${tg}.${command}(${ref}, { caller: ${process.pid} }) : { ok: false, why: 'the tabby-groups Tabby plugin is not loaded, or too old to sleep tabs' }`
  : `${tg}?.slash
  ? ${tg}.slash(${JSON.stringify(tab)}, ${JSON.stringify(command)}, ${JSON.stringify(arg)}, { caller: ${process.pid}, wait: ${wait} })
  : { ok: false, why: 'the tabby-groups Tabby plugin is not loaded, or too old for slash commands' }`;

let result;
for (const p of [page, ...others]) {
  result = await evaluateIn(p, call);
  // Only "no tab here" or "no group here" moves on to the next window; any other refusal is final.
  if (result?.ok || !/^no (tab matches|group )/.test(result?.why ?? '')) break;
}
for (const s of result?.skipped ?? []) console.error(`tab-cmd: skipped "${s.tab}": it ${s.why}`);
if (!result?.ok) {
  if (!result?.skipped?.length) console.error('tab-cmd: ' + (result?.why ?? 'no answer from Tabby'));
  process.exit(1);
}
console.log(sleepWake
  ? `tab-cmd: ${command === 'sleep' ? 'sleeping' : 'waking'}: ${result.done.length ? result.done.map((t) => `"${t}"`).join(', ') : 'none needed it'}`
  : `tab-cmd: typed "${result.typed}" into "${result.tab}"`);
