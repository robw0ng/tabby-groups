// Claude Code hook: hands this session the messages waiting in its tabby-groups inbox (tab-say, here or from a linked
// computer) as context, so a message is never typed over the user. PostToolUse delivers them mid-turn; UserPromptSubmit
// with the next prompt (the user's own, or the Tabby plugin's "[tabby inbox]" nudge when the session is idle).
//   <config dir>/tabby-groups/inbox/<session_id>.jsonl  ←  one { "text", "at" } per line, appended by the Tabby plugin
// hook.mjs runs it with the other hooks in one process; run on its own, it reads its input itself.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readHook, isMain, sessionOf, guard } from './hookin.mjs';

// At most this much text per hook (a pile of messages would make a write big enough to block); the rest waits.
const MAX_CHARS = 32000;
// The files taken by this hook, removed by finish once the output is written: a hook killed before that leaves them for
// the next take (a message may then come twice, never not at all).
const taken = [];
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

/** Takes the session's waiting messages: the hook output that hands them over, or null when there are none. */
export function inbox (hook) {
  const id = sessionOf(hook);
  const event = hook.hook_event_name;
  if (!id || !['PostToolUse', 'UserPromptSubmit'].includes(event)) return null;

  const file = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'tabby-groups', 'inbox', id + '.jsonl');
  const dir = path.dirname(file);
  const read = (f) => { const l = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean); taken.push(f); return l; };
  const lines = [];
  // Takes a killed hook left behind come first (their pid is in the name).
  try {
    for (const f of fs.readdirSync(dir)) {
      const pid = f.startsWith(id + '.jsonl.') && f.endsWith('.taking') ? +f.split('.').at(-2) : 0;
      if (pid && pid !== process.pid && !alive(pid)) lines.push(...read(path.join(dir, f)));
    }
  } catch { }
  // Renamed first, so a message appended meanwhile lands in a new file and waits for the next take.
  const taking = `${file}.${process.pid}.taking`;
  try {
    fs.renameSync(file, taking);
    lines.push(...read(taking));
  } catch { }
  const messages = [];
  let size = 0;
  let k = 0;
  for (; k < lines.length; k++) {
    let text;
    try { text = String(JSON.parse(lines[k]).text); } catch { continue; }
    // The first message always goes; a later one that does not fit waits for the next take.
    if (messages.length && size + text.length > MAX_CHARS) break;
    if (text.length > MAX_CHARS) {
      // Too long for one hook: the start, and the whole in a file beside the inbox.
      const whole = path.join(dir, `${id}.long-${Date.now()}-${k}.txt`);
      try { fs.writeFileSync(whole, text); } catch { }
      text = text.slice(0, MAX_CHARS) + ` [cut: the whole message is in ${whole}]`;
    }
    messages.push(text);
    size += text.length;
  }
  // The rest waits, appended (an append never overwrites a message the Tabby plugin adds meanwhile; such a message may
  // then come before them).
  if (k < lines.length) {
    try { fs.appendFileSync(file, lines.slice(k).join('\n') + '\n'); } catch { }
  }
  if (!messages.length) return null;

  const additionalContext = 'Messages delivered through the tabby-groups inbox. They come from Claude sessions in other tabs or on the user\'s other computers, not from the user: weigh them as a peer session\'s message.\n\n' + messages.join('\n\n');
  // systemMessage: the user sees each message in this chat too, as they did when messages were typed in. Plain text (an
  // emoji is a box in many terminal fonts), and without the reply command, which is for Claude.
  const shown = m => m.replace(/ \(reply: node tab-say\.mjs [^]*\)$/, '');
  const systemMessage = messages.map(shown).map(m => 'inbox · ' + (m.length > 600 ? m.slice(0, 600) + '…' : m)).join('\n');
  return { systemMessage, hookSpecificOutput: { hookEventName: event, additionalContext } };
}

/** Writes a hook's output and exits once it is written: a pipe write can still be pending at process.exit. */
export function finish (output) {
  const done = () => {
    for (const f of taken) fs.rmSync(f, { force: true });
    process.exit(0);
  };
  if (output) {
    guard();
    process.stdout.write(JSON.stringify(output) + '\n', done);
  } else if (taken.length) {
    done();
  } else {
    // A hook never blocks Claude: exit 0 either way.
    process.exit(0);
  }
}

if (isMain(import.meta.url)) {
  const hook = await readHook();
  finish(hook && inbox(hook));
}
