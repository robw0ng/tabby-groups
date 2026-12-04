// Shared by the Claude Code hooks (hook.mjs, and asking/inbox/compacting.mjs run on their own): the hook's JSON input.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';

/**
 * The hook's input from stdin, or null. A hook left running holds the session ("running stop hooks"), and a stdin that
 * never closes would keep it: the process ends within 3 s whatever happens, and reads only until its JSON is whole.
 */
export async function readHook () {
  setTimeout(() => process.exit(0), 3000);
  // Decoded as a stream, so a character split between two chunks stays whole.
  process.stdin.setEncoding('utf8');
  let input = '';
  for await (const chunk of process.stdin) {
    input += chunk;
    try { return JSON.parse(input); } catch { }
  }
  return null;
}

/**
 * Whether the module at `url` is the script node was started with. Node gives a module its real path, with links
 * followed (a macOS temp folder, a Windows junction), so the started path is resolved the same way.
 */
export function isMain (url) {
  try {
    return !!process.argv[1] && url === pathToFileURL(fs.realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
}

/**
 * Ends the process at 4 s even if it is stuck in a synchronous call, which stops its own timers (readHook's 3 s exit
 * among them): on Windows a write to a pipe nobody reads blocks, and a hook outlived its Claude that way. A worker
 * thread has timers of its own. Started only before such a write, as a thread costs a few ms on every hook.
 */
export function guard () {
  new Worker(`setTimeout(() => process.kill(${process.pid}), 4000)`, { eval: true }).unref();
}

/** A session id as Claude Code sends it, or null. */
export const sessionOf = (hook) => /^[0-9a-f-]{36}$/i.test(hook?.session_id ?? '') ? hook.session_id : null;
