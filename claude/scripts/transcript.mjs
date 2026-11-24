// What a waiting Claude session needs from the user, in one line, from the end of its transcript (read-only).
//   needsLine(lines, what): `lines` are the transcript's JSONL lines (the last ones are enough); `what` is 'blocked' (a
//   menu or a permission: the pending tool call) or 'asking' / 'needsYou' (the last reply's question or last line).
//   transcriptOf(sessionId): the session's transcript file under <config dir>/projects, or null.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MARKER = '❓ Waiting on you:';
// Transcripts can carry HTML entities (a command's "&&" as "&amp;&amp;"): decoded, &amp; last so "&amp;lt;" stays "&lt;".
const ENTITIES = { lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|quot|apos|nbsp);/gi, (m, e) => e[0] === '#'
  ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : +e.slice(1))
  : ENTITIES[e.toLowerCase()]).replace(/&amp;/gi, '&');
const short = (s) => decode(String(s ?? '')).replace(/\*\*|`/g, '').replace(/\s+/g, ' ').trim().slice(0, 160);

export function needsLine (lines, what) {
  for (let i = lines.length - 1; i >= 0; i--) {
    let entry;
    try { entry = JSON.parse(lines[i]); } catch { continue; }
    // A subagent's own steps (older Claude Code kept them in the main transcript) are not what the session waits on.
    const content = entry.type === 'assistant' && !entry.isSidechain && Array.isArray(entry.message?.content) ? entry.message.content : null;
    if (!content) continue;
    if (what === 'blocked') {
      const call = content.findLast((c) => c.type === 'tool_use');
      if (!call) continue;
      const input = call.input ?? {};
      if (call.name === 'AskUserQuestion') return short(input.questions?.[0]?.question ?? 'answer a question');
      if (call.name === 'ExitPlanMode') return 'approve the plan';
      // The subagent's own call is in its own transcript: name its task.
      if (call.name === 'Agent' || call.name === 'Task') return short(`a subagent needs permission (${input.description ?? 'a task'})`);
      return short(`allow ${call.name}: ${input.command ?? input.file_path ?? input.url ?? input.description ?? JSON.stringify(input)}`);
    }
    const text = content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
    if (!text.trim()) continue;
    const textLines = text.split('\n').map((l) => l.replace(/^[>*`_#\-\s]+|[*`_]+$/g, '').trim()).filter(Boolean);
    const marked = textLines.findLast((l) => l.startsWith(MARKER));
    return short(marked ? marked.slice(MARKER.length) : textLines.at(-1));
  }
  return '';
}

export function transcriptOf (sessionId, configDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')) {
  if (!/^[0-9a-f-]{36}$/i.test(sessionId ?? '')) return null;
  const projects = path.join(configDir, 'projects');
  try {
    for (const dir of fs.readdirSync(projects)) {
      const file = path.join(projects, dir, sessionId + '.jsonl');
      if (fs.existsSync(file)) return file;
    }
  } catch { }
  return null;
}

/** The last lines of a file (its last 1 MB), for needsLine. */
export function tailLines (file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const length = Math.min(size, 1 << 20);
    const buffer = Buffer.alloc(length);
    fs.readSync(fd, buffer, 0, length, size - length);
    return buffer.toString('utf8').split('\n');
  } catch {
    return [];
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}
