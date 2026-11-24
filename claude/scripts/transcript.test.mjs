// node transcript.test.mjs: what a waiting session needs, from transcript lines (transcript.mjs), with no Claude.
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { needsLine, transcriptOf } from './transcript.mjs';

const say = (...content) => JSON.stringify({ type: 'assistant', message: { content } });
const text = (t) => ({ type: 'text', text: t });
const tool = (name, input) => ({ type: 'tool_use', name, input });
const user = JSON.stringify({ type: 'user', message: { content: 'hi' } });

// Blocked: the pending tool call.
assert.strictEqual(needsLine([user, say(text('Running it.'), tool('Bash', { command: 'npm test' }))], 'blocked'), 'allow Bash: npm test');
assert.strictEqual(needsLine([say(tool('AskUserQuestion', { questions: [{ question: 'Which branch?' }] }))], 'blocked'), 'Which branch?');
assert.strictEqual(needsLine([say(tool('ExitPlanMode', {}))], 'blocked'), 'approve the plan');
assert.strictEqual(needsLine([say(tool('Agent', { description: 'Review the diff' }))], 'blocked'), 'a subagent needs permission (Review the diff)');
assert.strictEqual(needsLine([say(text('main')), JSON.stringify({ type: 'assistant', isSidechain: true, message: { content: [text('sub')] } })], 'asking'), 'main', 'a subagent step is skipped');
// Asking or finished: the marked line, else the last line of the last reply; markdown trimmed, one line.
assert.strictEqual(needsLine([say(text('Done.\n\n❓ Waiting on you: OK to push?'))], 'asking'), 'OK to push?');
assert.strictEqual(needsLine([say(text('All **tests pass**.\n- `main` is ahead 2')), 'not json', ''], 'needsYou'), 'main is ahead 2');
assert.strictEqual(needsLine([say(text('a')), say(tool('Read', { file_path: 'x' }))], 'needsYou'), 'a', 'a tool call has no text: the reply before');
assert.strictEqual(needsLine([], 'asking'), '');
// HTML entities are decoded; an escaped entity stays escaped once.
assert.strictEqual(needsLine([say(tool('Bash', { command: 'npm ci &amp;&amp; npm test &gt; out.txt' }))], 'blocked'), 'allow Bash: npm ci && npm test > out.txt');
assert.strictEqual(needsLine([say(text('Use &amp;lt;b&amp;gt; or &#39;x&#x27; &quot;y&quot;'))], 'asking'), 'Use &lt;b&gt; or \'x\' "y"');
assert.ok(needsLine([say(text('x'.repeat(500)))], 'asking').length <= 160);

// The transcript is found by session id in any project folder.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-tr-'));
try {
  const id = '11111111-2222-3333-4444-555555555555';
  fs.mkdirSync(path.join(dir, 'projects', 'C--repo'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'projects', 'C--repo', id + '.jsonl'), '');
  assert.strictEqual(transcriptOf(id, dir), path.join(dir, 'projects', 'C--repo', id + '.jsonl'));
  assert.strictEqual(transcriptOf('99999999-2222-3333-4444-555555555555', dir), null);
  assert.strictEqual(transcriptOf('../etc', dir), null, 'only a session id');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log('transcript: all passed');
