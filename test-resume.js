// node test-resume.js: checks the Claude resume command and its quoting (PowerShell on Windows, POSIX elsewhere).
const { resumeCommand } = require('./resume')
const win = (raw, id) => resumeCommand('claude', raw, id, true)
const exe = String.raw`"C:\Users\me\AppData\Roaming\npm\node_modules\@anthropic-ai\claude-code\bin\claude.exe"`
const cases = [
  [String.raw`${exe} --resume feature-x --add-dir C:\repo --add-dir C:\app --permission-mode acceptEdits`, String.raw`claude --resume feature-x --add-dir C:\repo --add-dir C:\app --permission-mode acceptEdits`],
  [`${exe} --resume d7a894c7-f7ff-49d7-b5ec-7c6aa0409d0b`, 'claude --resume d7a894c7-f7ff-49d7-b5ec-7c6aa0409d0b'],
  [`${exe} --dangerously-skip-permissions "fix the bug"`, 'claude --continue --dangerously-skip-permissions'],
  [`${exe} --effort high --model opus --name my-session`, 'claude --resume my-session --effort high --model opus'],
  [`${exe} --some-new-flag val --resume x`, 'claude --resume x'],
  [`${exe} --verbose "do it" --print`, 'claude --continue --verbose'],
  [`${exe} --session-id 1234 --fork-session -c`, 'claude --continue'],
  [`${exe} --name "x $(Remove-Item ~ -r)"`, 'claude --resume "x `$(Remove-Item ~ -r)"'],
  [`${exe} --append-system-prompt "a \`b"`, 'claude --continue --append-system-prompt "a ``b"'],
  [`${exe} --name @splat`, 'claude --resume "@splat"'],
]
let bad = 0
// A session id from Claude's process record wins over the name and replaces --continue.
const id = '8edc92ee-4ee8-4b27-9f8e-15c95c32e151'
const idCases = [
  [String.raw`${exe} -n my-session --add-dir C:\repo`, String.raw`claude --resume ${id} --add-dir C:\repo`],
  [`${exe} -c "go on"`, `claude --resume ${id}`],
]
for (const [raw, want] of idCases) { const got = win(raw, id); if (got !== want) { bad++; console.log('FAIL id', raw, '\n  got ', got, '\n  want', want) } }
for (const [raw, want] of cases) { const got = win(raw); if (got !== want) { bad++; console.log('FAIL', raw.slice(exe.length), '\n  got ', got, '\n  want', want) } }
// macOS and Linux: POSIX single quotes.
const posix = raw => resumeCommand('claude', raw, undefined, false)
const posixCases = [
  [`${exe} --name "it's $(x)"`, String.raw`claude --resume 'it'\''s $(x)'`],
  ['/Users/me/.local/bin/claude --resume abc --add-dir /Users/me/repo', 'claude --resume abc --add-dir /Users/me/repo'],
]
for (const [raw, want] of posixCases) { const got = posix(raw); if (got !== want) { bad++; console.log('FAIL posix', raw, '\n  got ', got, '\n  want', want) } }
// The macOS native claude shows its version as the process name; its command line still names it. A folder named claude does not.
const isClaude = require('./processes').APPS.find(([k]) => k === 'claude')[1]
for (const [p, want] of [[{ name: '2.1.339', cmd: 'claude --continue' }, true], [{ name: '2.1.339', cmd: '/users/me/.local/bin/claude' }, true],
    [{ name: 'node', cmd: 'node /users/me/claude/x.js' }, false]]) {
    if (isClaude(p) !== want) { bad++; console.log('FAIL claude process', p.cmd) }
}
console.log(bad ? bad + ' failed' : 'all ' + (cases.length + posixCases.length + idCases.length) + ' passed')
if (bad) process.exitCode = 1
