// node hooks-exit.test.mjs: every hook ends by itself while Claude Code's stdin stays open. With nothing sent it exits on
// its 3 s timer; with its whole JSON sent it does its work and exits at once. A hook left running holds the session.
// A hook does its work (writes its file, prints its message) only after its read loop ends, and the loop ends only on
// whole JSON: a hook that waited for stdin to close would reach its 3 s timer first and do nothing. So the work done,
// with exit 0, proves the early exit; the time is only logged (a busy machine can take 3 s just to start node).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const cfg = fs.mkdtempSync(path.join(os.tmpdir(), 'hooks-exit-'));
const id = '11111111-2222-3333-4444-555555555555';
/** Runs a hook with stdin never closed; `input` is written first when given, `split` writes it in two halves 300 ms apart. */
const run = (file, input, split) => new Promise((resolve) => {
  const t = Date.now();
  let out = '';
  const p = spawn(process.execPath, [path.isAbsolute(file) ? file : path.join(import.meta.dirname, file)], { stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, CLAUDE_CONFIG_DIR: cfg } });
  p.stdout.on('data', (d) => { out += d; });
  const json = input && JSON.stringify(input);
  if (json && split) {
    p.stdin.write(json.slice(0, json.length >> 1));
    setTimeout(() => p.stdin.write(json.slice(json.length >> 1)), 300);
  } else if (json) {
    p.stdin.write(json);
  }
  const kill = setTimeout(() => p.kill(), 8000);
  p.on('exit', (code) => { clearTimeout(kill); resolve({ code, ms: Date.now() - t, out }); });
});

let bad = 0;
const check = (name, ok, detail) => { if (!ok) { bad++; console.error(`FAIL ${name} ${JSON.stringify(detail)}`); } };

const hooks = ['asking.mjs', 'compacting.mjs', 'inbox.mjs', 'hook.mjs'];
const idle = await Promise.all(hooks.map((f) => run(f)));
for (const r of idle) {
  check('nothing sent: exits 0 on its timer, well before 8 s', r.code === 0 && r.ms < 6000, r);
}
// Soft: a slow run is reported, not failed.
const early = Math.min(...idle.map((r) => r.ms)) - 1500;
const slow = (name, r) => { if (r.ms >= early) console.log(`note: ${name} took ${r.ms} ms (timer runs at about ${early + 1500} ms); passed on its output`); };

let r = await run('compacting.mjs', { session_id: id, hook_event_name: 'PreCompact', trigger: 'auto' }, true);
const compactFile = path.join(cfg, 'tabby-groups', 'compacting', id + '.json');
let written = null;
try { written = JSON.parse(fs.readFileSync(compactFile, 'utf8')); } catch { }
check('compacting: reads its input sent in two parts, writes its file and exits 0', r.code === 0 && written?.trigger === 'auto', { r, written });
slow('compacting', r);
r = await run('asking.mjs', { session_id: id, hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion' });
const askingFile = path.join(cfg, 'tabby-groups', 'asking', id + '.json');
check('asking: writes its file and exits 0', r.code === 0 && fs.existsSync(askingFile), { r });
slow('asking', r);
// The old hook (no early return: it waits for stdin to close) must fail the same check: its timer ends it before the
// work. A copy of asking.mjs beside a hookin.mjs whose read loop keeps going.
fs.rmSync(askingFile, { force: true });
const hangDir = path.join(cfg, 'hanging');
fs.mkdirSync(hangDir, { recursive: true });
const hanging = path.join(hangDir, 'asking.mjs');
fs.copyFileSync(path.join(import.meta.dirname, 'asking.mjs'), hanging);
const src = fs.readFileSync(path.join(import.meta.dirname, 'hookin.mjs'), 'utf8');
// First with the real reader: the copy must do its work, or "writes nothing" below would prove nothing.
fs.writeFileSync(path.join(hangDir, 'hookin.mjs'), src);
r = await run(hanging, { session_id: id, hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion' });
check('the copy works with the real reader', r.code === 0 && fs.existsSync(askingFile), { r });
fs.rmSync(askingFile, { force: true });
fs.writeFileSync(path.join(hangDir, 'hookin.mjs'), src.replace('try { return JSON.parse(input); } catch { }', 'try { JSON.parse(input); } catch { }'));
check('the check has teeth: a reader that never returns early was made', fs.readFileSync(path.join(hangDir, 'hookin.mjs'), 'utf8') !== src);
r = await run(hanging, { session_id: id, hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion' });
check('the old hanging hook writes nothing (so the check above would fail on it)', !fs.existsSync(askingFile), { r });
const inbox = path.join(cfg, 'tabby-groups', 'inbox');
fs.mkdirSync(inbox, { recursive: true });
fs.writeFileSync(path.join(inbox, id + '.jsonl'), JSON.stringify({ text: 'hello', at: 1 }) + '\n');
r = await run('inbox.mjs', { session_id: id, hook_event_name: 'UserPromptSubmit' });
let context = null;
try { context = JSON.parse(r.out).hookSpecificOutput.additionalContext; } catch { }
check('inbox: prints its message whole and exits 0', r.code === 0 && context?.endsWith('hello'), { r });
slow('inbox', r);

// hook.mjs: every event in one process, with the parts hooks.json once ran as separate processes.
fs.writeFileSync(askingFile, JSON.stringify({ kind: 'permission', since: 1 }));
fs.writeFileSync(path.join(inbox, id + '.jsonl'), JSON.stringify({ text: 'hi again', at: 2 }) + '\n');
r = await run('hook.mjs', { session_id: id, hook_event_name: 'PostToolUse', tool_name: 'Bash' });
context = null;
try { context = JSON.parse(r.out).hookSpecificOutput.additionalContext; } catch { }
check('hook.mjs on PostToolUse: clears the question and hands over the inbox, in one process', r.code === 0 && !fs.existsSync(askingFile) && context?.endsWith('hi again'), { r });
slow('hook.mjs', r);
fs.writeFileSync(askingFile, JSON.stringify({ kind: 'question', since: 1 }));
r = await run('hook.mjs', { session_id: id, hook_event_name: 'PreCompact', trigger: 'auto' });
const compactFile2 = path.join(cfg, 'tabby-groups', 'compacting', id + '.json');
check('hook.mjs on PreCompact: records the compaction and leaves the question alone', r.code === 0 && fs.existsSync(compactFile2) && fs.existsSync(askingFile), { r });
r = await run('hook.mjs', { session_id: id, hook_event_name: 'Stop' });
check('hook.mjs on Stop: clears the compaction and the question', r.code === 0 && !fs.existsSync(compactFile2) && !fs.existsSync(askingFile), { r });

// A pile of messages: at most MAX_CHARS of them per hook; the rest stay in the inbox, in order, for the next take.
const big = 'x'.repeat(20000);
fs.writeFileSync(path.join(inbox, id + '.jsonl'), [1, 2, 3].map((n) => JSON.stringify({ text: n + big, at: n })).join('\n') + '\n');
r = await run('hook.mjs', { session_id: id, hook_event_name: 'UserPromptSubmit' });
context = null;
try { context = JSON.parse(r.out).hookSpecificOutput.additionalContext; } catch { }
const left = fs.readFileSync(path.join(inbox, id + '.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).text[0]);
check('a pile of messages: one hook takes what fits, the rest wait in order', r.code === 0 && context?.includes('1' + big) && !context.includes('2' + big) && left.join() === '2,3', { code: r.code, left });
check('and nothing is left half-taken', !fs.readdirSync(inbox).some((f) => f.endsWith('.taking')));

// A take left by a hook that was killed before its output was written (a dead pid in the name) comes first next time.
fs.writeFileSync(path.join(inbox, id + '.jsonl'), JSON.stringify({ text: 'new', at: 5 }) + '\n');
fs.writeFileSync(path.join(inbox, `${id}.jsonl.999999.taking`), JSON.stringify({ text: 'kept', at: 4 }) + '\n');
fs.rmSync(path.join(inbox, id + '.jsonl'), { force: true });
fs.writeFileSync(path.join(inbox, id + '.jsonl'), JSON.stringify({ text: 'new', at: 5 }) + '\n');
r = await run('hook.mjs', { session_id: id, hook_event_name: 'UserPromptSubmit' });
context = null;
try { context = JSON.parse(r.out).hookSpecificOutput.additionalContext; } catch { }
check('a killed hook\'s take is delivered first, then removed', r.code === 0 && /kept\n\nnew$/.test(context ?? '') && !fs.readdirSync(inbox).some((f) => f.endsWith('.taking')), { r, files: fs.readdirSync(inbox) });

// One message longer than a hook takes: its start, and the whole in a file it names.
fs.writeFileSync(path.join(inbox, id + '.jsonl'), JSON.stringify({ text: 'y'.repeat(40000) + 'END', at: 6 }) + '\n');
r = await run('hook.mjs', { session_id: id, hook_event_name: 'UserPromptSubmit' });
context = null;
try { context = JSON.parse(r.out).hookSpecificOutput.additionalContext; } catch { }
const wholeFile = context?.match(/whole message is in (.+)\]$/)?.[1];
check('a very long message: cut, with the whole kept in a file', r.code === 0 && wholeFile && fs.readFileSync(wholeFile, 'utf8').endsWith('END'), { code: r.code, wholeFile });

// A hook blocked in a synchronous call (as a write to a pipe nobody reads blocks on Windows) stops its own 3 s timer:
// the worker-thread guard ends it anyway. A script that reads its input, then never returns.
const stuck = path.join(cfg, 'stuck.mjs');
fs.writeFileSync(stuck, `import { readHook, guard } from ${JSON.stringify(new URL('./hookin.mjs', import.meta.url).href)}; await readHook(); guard(); for (;;) { }`);
r = await run(stuck, { session_id: id, hook_event_name: 'Stop' });
check('a hook stuck in a synchronous call still ends, by the guard', r.ms < 7000 && r.code !== null, r);

fs.rmSync(cfg, { recursive: true, force: true });
console.log(bad ? `${bad} failed` : 'all passed');
process.exit(bad ? 1 : 0);
