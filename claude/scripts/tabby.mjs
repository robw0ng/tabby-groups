// Drives Tabby's tab groups through its DevTools port (Tabby started with --remote-debugging-port=<port>).
//   node tabby.mjs open --group <g> --name <n> --dir <folder> --file <launch.ps1|launch.sh> [--app claude|codex|shell] [--port 9222]
//   node tabby.mjs open --group <g> --name <n> --dir <folder> [--run "<command>"] [--parent <p>] [--focus] [--port 9222]
//   (opens in the background: the user stays on their tab; --focus switches them to the new one)
//   node tabby.mjs open --name <n> --dir <folder> [--run "<command>"] (--after | --before) <tab> [--focus] [--port 9222]
//   (the new tab goes right after or before that tab, in its group; a --group given too must be that tab's group)
//   node tabby.mjs list [--port 9222]
//   node tabby.mjs waiting [--json] [--port 9222]   (every Claude tab waiting on the user, oldest first: blocked on a menu or
//   permission, asking in text, or finished and unseen; each with what it needs, from its transcript: one line per tab,
//   or with --json one JSON line { waiting, summary })
//   node tabby.mjs move --tab <number|title> (--group <g> [--parent <p>] | --none) [--port 9222]
//   node tabby.mjs move --tab <number|title> (--before | --after) <number|title> [--port 9222]   (right before or after that
//   tab, in its group, as a drop in the side bar does)
//   node tabby.mjs move --tab <number|title> --window <n|new> [--port 9222]   (the running tab, with its group, to window n,
//   oldest first; a title is found in any window)
// Prints one JSON line. Exit 2 when the port is closed (a launcher can fall back; nothing was opened), 1 on any other error
// before a tab exists, and 3 when Tabby got the request but gave no answer (a tab may exist: do not open a second one).
// An error after the new tab exists still exits 0, with a "warning" in the JSON and on stderr.
// With the tabby-groups Tabby plugin (window.__tabbyGroups, v1+): real collapsible groups. Without it: `open --file` keeps a
// group's tabs side by side in one colour; --run and move need the plugin.
// --app claude|codex: the app names its own tab (Claude Code shows "✳ <session name>"), so no fixed title is kept;
// --app shell keeps the short title. This never splits panes.
// It drives Tabby's own Angular services (AppService, ProfilesService), an internal API: re-test after a Tabby update.
// With several Tabby windows, it acts on the window whose tab runs the caller (--caller-pid <pid>, default this process),
// else the focused one; the JSON's "window" is { index, count, by: only|caller|focused|first }.
import { callerPage, pageWithTab } from './tabby-window.mjs';
const args = process.argv.slice(2);
const cmd = args[0];
const opt = (k, d) => { const i = args.indexOf('--' + k); return i > 0 ? args[i + 1] : d; };
const flag = (k) => args.includes('--' + k);
const port = opt('port', '9222');

if (!['open', 'list', 'move', 'waiting'].includes(cmd)) {
  console.error('tabby: usage: node tabby.mjs open|list|move|waiting … (see the top of this file)');
  process.exit(1);
}
const closed = () => {
  console.error(`tabby: no DevTools port ${port} — start Tabby with --remote-debugging-port=${port}`);
  process.exit(2);
};
// move --window takes the tab from whichever window has it (by title; a number is the caller's window's tab).
const byTab = cmd === 'move' && opt('window') && !/^\d+$/.test(opt('tab') ?? '1') ? await pageWithTab(port, opt('tab')) : null;
const { page, window: win, note: winNote } = byTab ?? await callerPage(port, opt('caller-pid', process.pid));
if (!page) closed();
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => { ws.addEventListener('open', r, { once: true }); ws.addEventListener('error', closed, { once: true }); });
ws.removeEventListener('error', closed);
// Once the request is sent, no answer means the outcome is unknown: exit 3, never 1 or 2.
const unknown = (why) => { console.error(`tabby: ${why}; Tabby got the request, so a tab may exist`); process.exit(3); };
const evaluate = (expression) => new Promise((resolve) => {
  ws.addEventListener('message', (e) => resolve(JSON.parse(e.data)), { once: true });
  ws.addEventListener('close', () => unknown('the DevTools connection closed'), { once: true });
  setTimeout(() => unknown('no answer in 60 s'), 60000).unref();
  ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
});

// --tab, --before, --after: the 1-based number the side bar shows, or a title: exact first, then one unique
// case-insensitive match. Runs inside Tabby (inTabby puts it there).
function findTab (app, ref) {
  const title = (t) => t.customTitle || t.title || '';
  const number = /^\d+$/.test(ref);
  let tab = number ? app.tabs[+ref - 1] : app.tabs.find((t) => title(t) === ref);
  if (!tab && !number) {
    const hits = app.tabs.filter((t) => title(t).toLowerCase().includes(String(ref).toLowerCase()));
    if (hits.length > 1) throw new Error(`"${ref}" matches ${hits.length} tabs: ${hits.map(title).join(', ')}`);
    tab = hits[0];
  }
  if (!tab) throw new Error(`no tab "${ref}"`);
  return tab;
}

// Runs inside Tabby. Without the plugin, a tab's group is a tag set at open; a tab without one (Tabby reloaded) falls back to its colour.
const inTabby = (fn, input) => `(async () => {
  ${findTab}
  const { ɵgetLContext } = require('@angular/core');
  const core = require('tabby-core');
  const lv = ɵgetLContext(document.querySelector('app-root')).lView;
  const app = lv[8].app, profiles = lv[9].get(core.ProfilesService);
  const groupOf = (t) => t.__workflowGroup ?? null;
  const before = app.tabs.length;
  try {
    return await (${fn})(app, profiles, groupOf, ${JSON.stringify(input)});
  } catch (e) {
    // The tab exists, so the open happened: report it, or a launcher falls back and opens a second window.
    if (app.tabs.length > before) return { tab: ${JSON.stringify(input.name ?? null)}, group: ${JSON.stringify(input.group ?? null)}, warning: String(e?.message ?? e) };
    throw e;
  }
})()`;

const open = async (app, profiles, groupOf, o) => {
  const tg = window.__tabbyGroups;
  // --after / --before: found first, so a bad name fails before a tab opens; the new tab takes that tab's group.
  const nearRef = o.after ?? o.before;
  let near = null;
  if (nearRef) {
    if (!(tg?.version >= 1 && tg.drop)) throw new Error('open --after/--before needs the tabby-groups Tabby plugin');
    near = findTab(app, nearRef);
    const g = tg.list().find((x) => x.id === near.__tg);
    if (o.group && o.group !== g?.name && o.group !== g?.path) throw new Error(`"${nearRef}" is ${g ? `in group "${g.path}"` : 'in no group'}, not in "${o.group}"`);
    o = { ...o, group: g?.path ?? null, parent: undefined };
  }
  // Right after or before that tab, as a side-bar drop puts it (pins and subgroups as there).
  const place = (tab) => {
    if (near && tab !== near && !tg.drop(tab, near, o.before ? 'before' : 'after')) throw new Error(`the tab opened, but could not go ${o.before ? 'before' : 'after'} "${nearRef}"`);
  };
  // Group names are unique only among siblings: --parent picks the group of that name inside the parent (a name or a
  // path), made when missing; without it, --group is a name only one group has, or a path such as "tooling/maintainers".
  // A launch never moves a group that exists.
  const named = (g, ref) => g.name === ref || g.path === ref;
  const parentId = o.parent && tg?.version >= 1 ? tg.list().find((g) => named(g, o.parent))?.id : null;
  const existing = tg?.version >= 1 && o.group ? tg.list().find((g) => o.parent ? g.name === o.group && !!parentId && g.parentId === parentId : named(g, o.group)) : null;
  const parent = o.parent ? { parent: o.parent } : {};
  const note = o.parent && tg?.version >= 1 && !tg.list().some((g) => named(g, o.parent)) ? { warning: `parent group "${o.parent}" did not exist in this window, so it was created` } : {};
  const groupOfTab = (tab) => tg.list().find((x) => x.id === tab?.__tg);
  // The plugin's open fails before it types the command: close the bare shell it left, so a fallback gives one session.
  const tgOpen = async (opts) => {
    const before = new Set(app.tabs);
    try {
      return await tg.open({ ...opts, focus: !!o.focus });
    } catch (e) {
      for (const t of app.tabs.filter((t) => !before.has(t))) await app.closeTab(t, false);
      throw e;
    }
  };
  if (!o.file) {
    if (!(tg?.version >= 1)) throw new Error('open without --file needs the tabby-groups Tabby plugin');
    // The plugin's open uses Tabby's default profile and types --run once the shell is ready.
    const n = await tgOpen({ title: o.name, cwd: o.dir, run: o.run, group: o.group ?? undefined, ...parent });
    const tab = app.tabs[n - 1];
    place(tab);
    const g = groupOfTab(tab);
    return { tab: o.name, group: o.group, parent: g?.parent ?? null, color: g?.color, index: app.tabs.indexOf(tab), groupSize: g?.tabs.length, plugin: true, ...note };
  }
  const palette = ['#f2756a', '#8ef58a', '#fdffad', '#86b7f7', '#f48cf6', '#d7cff9']; // the tabby-groups plugin's palette
  let h = 0; for (const c of o.group ?? '') h = (h * 31 + c.charCodeAt(0)) >>> 0;
  // A new subgroup never takes its parent's colour, or the two panels melt into one.
  const parentColor = o.parent ? window.__tabbyGroups?.list().find((g) => g.name === o.parent || g.path === o.parent)?.color : null;
  const color = palette[h % palette.length] === parentColor ? palette[(h + 1) % palette.length] : palette[h % palette.length];
  const mine = app.tabs.filter((t) => groupOf(t) === o.group || (!groupOf(t) && t.color === color));
  // A .ps1 launch script runs in PowerShell 7, by the full path Tabby found for its own profile (so Tabby's PATH does not
  // matter); any other launch script is sourced in the default profile's shell (zsh or bash on macOS and Linux).
  const ps1 = /\.ps1$/i.test(o.file);
  // Without such a profile on macOS, the usual install places: a Tabby started from the Dock has launchd's bare PATH.
  const pwsh = (await profiles.getProfiles()).find((p) => p.id === 'local:powershell-core')?.options?.command
    ?? (process.platform === 'win32' ? 'pwsh.exe'
      : ['/opt/homebrew/bin/pwsh', '/usr/local/bin/pwsh', '/usr/local/microsoft/powershell/7/pwsh'].find((p) => require('fs').existsSync(p)) ?? 'pwsh');
  const ownTitle = o.app === 'claude' || o.app === 'codex';
  if (tg?.version >= 1) {
    // The launch script is typed into a plain shell, not passed as -File: Tabby saves a tab's command line, so a -File tab
    // would run its launch script again after a restart and start a new session. The plugin resumes the session instead.
    // The name is set while the tab is filed (the plugin puts the tab whose title equals the group first).
    const shell = ps1
      ? { command: pwsh, args: ['-NoLogo'], run: `& '${o.file.replace(/'/g, "''")}'` }
      : { run: `. '${o.file.replace(/'/g, "'\\''")}'` };
    const n = await tgOpen({ title: o.name, cwd: o.dir, ...shell, group: o.group ?? undefined, ...existing || !o.group ? {} : { color }, ...parent });
    const tab = app.tabs[n - 1];
    if (ownTitle) tab.setCustomTitle(''); // hand the title back to the app
    place(tab);
    const g = groupOfTab(tab);
    return { tab: o.name, group: o.group, parent: g?.parent ?? null, color: g?.color, index: app.tabs.indexOf(tab), groupSize: g?.tabs.length, plugin: true, ...note };
  }
  if (!ps1) throw new Error('a launch script other than .ps1 needs the tabby-groups Tabby plugin');
  const profile = { type: 'local', name: o.name, options: { command: pwsh, args: ['-NoLogo', '-NoExit', '-File', o.file], cwd: o.dir, env: {} } };
  const inner = await profiles.openNewTabForProfile(profile);
  const tab = app.getParentTab(inner) ?? inner; // the call returns the terminal; the tab bar holds its wrapper
  tab.setCustomTitle(o.name);
  tab.color = color;
  tab.__workflowGroup = o.group;
  if (ownTitle) tab.setCustomTitle('');
  // Keep the group together: the run's own tab (name = run) leads it, every other tab goes after its last tab.
  // A new group goes to the end, where Tabby put it.
  if (mine.length) {
    const at = o.name === o.group ? app.tabs.indexOf(mine[0]) : app.tabs.indexOf(mine[mine.length - 1]) + 1;
    app.moveTabToIndex(tab, at);
  }
  return { tab: tab.customTitle, color, index: app.tabs.indexOf(tab), groupSize: mine.length + 1 };
};

const list = async (app, profiles, groupOf) =>
  window.__tabbyGroups?.version >= 1 ? { plugin: true, groups: window.__tabbyGroups.list() } : app.tabs.map((t, i) => ({ index: i, group: groupOf(t), title: t.customTitle || t.title, color: t.color }));

// The Claude panes waiting on the user, from the plugin's state (the transcript lines are read outside Tabby, below).
const waiting = async (app) => {
  const tg = window.__tabbyGroups;
  if (!(tg?.version >= 1)) throw new Error('waiting needs the tabby-groups Tabby plugin');
  const groups = tg.list();
  const out = [];
  app.tabs.forEach((tab, i) => {
    for (const pane of tab.getAllTabs?.() ?? [tab]) {
      const info = pane.__tgInfo;
      const a = info?.agent;
      if (info?.kind !== 'claude' || !a) continue;
      // A menu or a permission blocks; a question in the text only asks; a finished turn nobody looked at needs you.
      const what = a.asking ? (a.asking.source === 'text' ? 'asking' : 'blocked') : a.needsYou ? 'needsYou' : null;
      if (!what) continue;
      out.push({ n: i + 1, tab: pane.customTitle || pane.title, group: groups.find((g) => g.id === tab.__tg)?.path ?? null,
        what, kind: a.asking?.kind ?? null, since: a.asking?.since ?? a.since ?? null, sessionId: info.sessionId ?? null });
    }
  });
  return out;
};

// --tab (and --before / --after): see findTab.
const move = async (app, profiles, groupOf, o) => {
  const tg = window.__tabbyGroups;
  if (!(tg?.version >= 1)) throw new Error('move needs the tabby-groups Tabby plugin');
  const title = (t) => t.customTitle || t.title || '';
  // A title goes to the plugin as it is: it also matches the panes of a split tab.
  if (o.window) {
    if (!tg.move) throw new Error('move --window needs tabby-groups 0.1.4 or later in Tabby');
    const tab = /^\d+$/.test(o.tab) ? app.tabs[+o.tab - 1] : o.tab;
    if (!tab) throw new Error(`no tab ${o.tab}`);
    const r = await tg.move(tab, o.window === 'new' ? 'new' : +o.window);
    if (!r.ok) throw new Error(r.why);
    return { tab: typeof tab === 'string' ? tab : title(tab), movedTo: r.window };
  }
  const tab = findTab(app, o.tab);
  const nearRef = o.before ?? o.after;
  if (nearRef) {
    // As a drop in the side bar: right before or after that tab, joining its group (pins and subgroups as there).
    const near = findTab(app, nearRef);
    if (near === tab) throw new Error('--tab and --before/--after name the same tab');
    if (!tg.drop(tab, near, o.before ? 'before' : 'after')) throw new Error(`"${title(tab)}" cannot go there`);
  } else if (o.none) tg.removeTab(tab);
  else tg.addTab(tab, o.group, o.parent ? { parent: o.parent } : {});
  return { tab: title(tab), group: tg.list().find((g) => g.id === tab.__tg)?.path ?? null, index: app.tabs.indexOf(tab) };
};

const input = { group: opt('group'), name: opt('name'), dir: opt('dir'), file: opt('file'), app: opt('app', 'shell'), run: opt('run'), parent: opt('parent'), tab: opt('tab'), none: flag('none'), window: opt('window'), focus: flag('focus'), before: opt('before'), after: opt('after') };
if (input.before && input.after) { console.error('tabby: --before or --after, not both'); process.exit(1); }
// One place per command: a mix would silently drop one of them.
if (cmd === 'move' && [input.group, input.none, input.window, input.before ?? input.after].filter(Boolean).length > 1) { console.error('tabby: move takes one of --group, --none, --window, --before, --after'); process.exit(1); }
if (cmd === 'open' && (input.before || input.after) && input.parent) { console.error('tabby: open --after/--before takes that tab\'s group; leave out --parent'); process.exit(1); }
if (cmd === 'open' && (!input.name || (!input.group && !input.before && !input.after))) { console.error('tabby: open needs --name and --group (or --after/--before)'); process.exit(1); }
if (cmd === 'move' && (!input.tab || (!input.group && !input.none && !input.window && !input.before && !input.after))) { console.error('tabby: move needs --tab and --group, --none, --window, --before or --after'); process.exit(1); }
const r = await evaluate(inTabby({ open, list, move, waiting }[cmd], input));
if (!r.result) unknown('DevTools error: ' + (r.error?.message ?? JSON.stringify(r)));
if (r.result.exceptionDetails) {
  console.error('tabby: ' + (r.result.exceptionDetails.exception?.description ?? JSON.stringify(r.result.exceptionDetails)).split('\n')[0].replace(/^Error: /, ''));
  process.exit(1);
}
let value = r.result.result.value;
if (cmd === 'waiting') {
  // Oldest first, each with how long and what it needs, plus a summary to show the user.
  const { needsLine, transcriptOf, tailLines } = await import('./transcript.mjs');
  const ago = (ms) => {
    const m = Math.round(ms / 60000);
    const h = Math.round(ms / 3600000);
    return m < 60 ? `${Math.max(1, m)}m` : h < 24 ? `${h}h` : `${Math.round(ms / 86400000)}d`;
  };
  const label = { blocked: 'blocked', asking: 'asks', needsYou: 'done, unseen' };
  const tabs = (value ?? []).sort((a, b) => (a.since ?? Infinity) - (b.since ?? Infinity)).map(({ sessionId, ...t }) => {
    const file = transcriptOf(sessionId);
    const needs = file ? needsLine(tailLines(file), t.what) : '';
    return { ...t, waitingFor: t.since ? ago(Date.now() - t.since) : null, needs };
  });
  const summary = tabs.length ? tabs.map((t) => `#${t.n} ${t.group ? t.group + ' · ' : ''}${t.tab} · ${label[t.what]}${t.waitingFor ? ' ' + t.waitingFor : ''}${t.needs ? ' · ' + t.needs : ''}`).join('\n') : 'Nothing is waiting on you.';
  value = { waiting: tabs, summary };
  // For a person in a terminal: the lines only. --json for scripts and Claude.
  if (!flag('json')) {
    console.log(summary);
    process.exit(0);
  }
}
if (value?.warning) console.error('tabby: warning: ' + value.warning);
if (winNote) console.error('tabby: ' + winNote);
if (value && typeof value === 'object' && !Array.isArray(value)) value.window = win;
console.log(JSON.stringify(value));
process.exit(0);
