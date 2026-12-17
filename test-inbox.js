// node test-inbox.js: the inbox's choices (inbox.js) on fake panes, without Tabby; and which waits block (agent.js).
const assert = require('assert')

// Blocked: a question menu or a permission prompt; a question at the end of a turn's text only waits.
{
    const { isBlocked } = require('./agent')
    assert.strictEqual(isBlocked({ kind: 'question', since: 1 }), true, 'a question menu blocks')
    assert.strictEqual(isBlocked({ kind: 'permission', since: 1 }), true, 'a permission prompt blocks')
    assert.strictEqual(isBlocked({ kind: 'question', since: 1, source: 'text' }), false, 'a question in the text only waits')
    assert.strictEqual(isBlocked(null), false, 'nothing asked')
    // Auto-sleep's clock: the latest of going idle, typing, the tab on screen, and this Tabby's start.
    const { idleFor } = require('./agent')
    const h = 3600000
    assert.strictEqual(idleFor({ since: 0, start: 0 }, 4 * h), 4 * h)
    assert.strictEqual(idleFor({ since: 0, typed: 3 * h, used: 2 * h, start: 0 }, 4 * h), h, 'typed an hour ago')
    assert.strictEqual(idleFor({ since: 0, used: 3.5 * h }, 4 * h), 0.5 * h, 'on screen half an hour ago')
    assert.strictEqual(idleFor({ since: 0, start: 3 * h }, 4 * h), h, 'idle before a restart does not count')
}
const fs = require('fs')
const os = require('os')
const path = require('path')

process.env.CLAUDE_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-inbox-'))
const { createInbox, inboxDir, NUDGE, whyNotReady, emptyPrompt, inBox, notAtPrompt } = require('./inbox')
const id = '11111111-2222-3333-4444-555555555555'
const wait = ms => new Promise(r => setTimeout(r, ms))

// A typed slash command (tab-cmd): only into an idle Claude that asks nothing and has an empty, quiet input box.
{
    const p = (agent, extra = {}) => ({ __tgInfo: { kind: 'claude', agent }, ...extra })
    const now = 100000
    // Claude Code's idle screen: the input box is an empty "❯" line between two rules.
    const rule = '─'.repeat(40)
    const idle = ['● done', rule + ' my-session ─', '❯\u00a0', rule, '  372k/1m (37%) | effort: med']
    assert.strictEqual(emptyPrompt(idle), true)
    assert.strictEqual(emptyPrompt([rule, '❯ half a sentence', rule]), false, 'text in the box')
    assert.strictEqual(emptyPrompt(['  Resume a conversation', '❯ 1. yesterday', '  2. today']), false, 'a picker the user opened')
    assert.strictEqual(emptyPrompt([...idle, '  -- NORMAL --']), false, 'vim normal mode')
    assert.strictEqual(emptyPrompt(null), false, 'no screen')
    assert.strictEqual(whyNotReady(p({ state: 'waiting' }), now, idle), null, 'idle and clear')
    assert.match(whyNotReady(p({ state: 'waiting' }), now, ['  Select model', '❯ Opus']), /empty input box/)
    assert.match(whyNotReady(p({ state: 'waiting' }, { __tgTypingIn: true }), now, idle), /typed in/, 'another sender is typing')
    assert.match(whyNotReady(p({ state: 'busy' }), now), /working/)
    assert.match(whyNotReady(p(undefined), now), /working/, 'state not known yet: not ready')
    assert.match(whyNotReady(p({ state: 'waiting', asking: { kind: 'permission' } }), now), /question or a permission/)
    assert.match(whyNotReady(p({ state: 'waiting', asking: { kind: 'question', source: 'text' } }), now), /question/, 'a question in the text too')
    assert.match(whyNotReady(p({ state: 'waiting', compacting: { since: 1 } }), now), /compacting/)
    assert.match(whyNotReady(p({ state: 'waiting' }, { __tgDraft: true }), now), /unsent text/)
    // The box row as Claude Code draws it (seen in a real tab): '❯', a no-break space, a space. An empty box on screen
    // wins over a stale typed-keys guess (text cleared with Backspace or Ctrl+U).
    const nbspRow = [rule + ' wo-forms ─', '❯  ', rule]
    assert.strictEqual(emptyPrompt(nbspRow), true)
    assert.strictEqual(whyNotReady(p({ state: 'waiting' }, { __tgDraft: true }), now, nbspRow), null, 'stale draft, empty box')
    assert.match(whyNotReady(p({ state: 'waiting' }, { __tgDraft: true }), now, [rule, '❯ half', rule]), /unsent text/, 'draft and text on screen')
    assert.match(whyNotReady(p({ state: 'waiting' }, { __tgTyped: now - 1000 }), now), /typed in/)
    assert.strictEqual(whyNotReady(p({ state: 'waiting' }, { __tgTyped: now - 5000 }), now, idle), null, 'typing stopped a while ago')
}

// Wake types the resume only onto a bare shell prompt. The vetty tab's line: someone's unsent text, so no.
assert.strictEqual(notAtPrompt(['Resume this session with:', 'PS C:\\vetty> '], 'pwsh'), null)
assert.strictEqual(notAtPrompt(['me@box:~/repo$ '], 'bash'), null)
assert.strictEqual(notAtPrompt(['C:\\repo>'], 'cmd'), null)
// Inside PowerShell, an ssh session or a REPL is not its prompt; elsewhere ">" (a REPL's) never counts.
assert.match(notAtPrompt(['me@server:~$ '], 'pwsh'), /bare shell prompt/, 'ssh from pwsh')
assert.match(notAtPrompt(['> '], 'pwsh'), /bare shell prompt/, 'node REPL in pwsh')
assert.match(notAtPrompt(['>>> '], 'bash'), /bare shell prompt/, 'python REPL in bash')
assert.match(notAtPrompt(['PS C:\\vetty> heads up I forgot about the vendor recommender for the lock trades feature. going to dig into what that means for this and'], 'pwsh'), /bare shell prompt/)
assert.match(notAtPrompt(['  Local: http://localhost:3000'], 'pwsh'), /bare shell prompt/, 'a server running')
assert.match(notAtPrompt(null), /bare shell prompt/, 'no screen')

function pane (state, extra = {}) {
    const p = { sent: [], sendInput (d) { this.sent.push(d) }, __tgInfo: { kind: 'claude', sessionId: id, agent: { state, ...extra } } }
    return p
}

;(async () => {
    // Claude's idle box on every pane's screen, unless a pane says otherwise (its __screen).
    const box = ['─'.repeat(40), '❯ ', '─'.repeat(40)]
    const inbox = createInbox({ app: {}, isDisposed: () => false, screenOf: p => p.__screen === undefined ? box : p.__screen })
    try {
        // Busy: queued only, nothing typed.
        const busy = pane('busy')
        inbox.watchInput(busy)
        assert.strictEqual(await inbox.deliver(busy, 'hi'), 'inbox')
        assert.deepStrictEqual(busy.sent, [])
        assert.match(fs.readFileSync(path.join(inboxDir, id + '.jsonl'), 'utf8'), /"text":"hi"/)

        // Idle and clear: the nudge, as text then Enter, not counted as the user's typing.
        const idle = pane('waiting')
        inbox.watchInput(idle)
        await inbox.onAgent(idle)
        await wait(200)
        assert.ok(idle.sent[0].startsWith(NUDGE) && idle.sent[1] === '\r' && idle.sent.length === 2)
        assert.ok(!idle.__tgDraft && !idle.__tgTyped)
        // A session without the hook keeps its file: no second nudge until a new message arrives.
        await inbox.onAgent(idle)
        assert.strictEqual(idle.sent.length, 2)

        // A menu question or a permission prompt: never typed into (a key would answer it).
        for (const asked of [{ kind: 'question' }, { kind: 'permission' }]) {
            const asking = pane('waiting', { asking: asked })
            inbox.watchInput(asking)
            await inbox.onAgent(asking)
            assert.deepStrictEqual(asking.sent, [])
        }
        // A question asked in plain text waits at a normal prompt: the nudge goes in.
        const texted = pane('waiting', { asking: { kind: 'question', source: 'text' } })
        inbox.watchInput(texted)
        await inbox.onAgent(texted)
        await wait(200)
        assert.ok(texted.sent[0]?.startsWith(NUDGE))

        // A draft holds the nudge; Enter sends the user's box, then Esc empties a new one and the nudge follows.
        const typing = pane('waiting')
        inbox.watchInput(typing)
        typing.sendInput('half a sent')
        assert.ok(typing.__tgDraft)
        await inbox.onAgent(typing)
        assert.deepStrictEqual(typing.sent, ['half a sent'])
        typing.sendInput('ence\r')
        assert.ok(!typing.__tgDraft)
        typing.sendInput('x')
        typing.sendInput('\x1b')
        assert.ok(!typing.__tgDraft)
        // Typed just now: it waits for 3 s of quiet.
        await inbox.onAgent(typing)
        assert.strictEqual(typing.sent.length, 4)
        typing.__tgTyped = Date.now() - 5000
        await inbox.onAgent(typing)
        await wait(200)
        assert.ok(typing.sent[4].startsWith(NUDGE) && typing.sent.length === 6)

        // Tabby's own keyboard sends Buffers: they make and clear a draft too.
        const keyboard = pane('waiting')
        inbox.watchInput(keyboard)
        keyboard.sendInput(Buffer.from('x'))
        assert.ok(keyboard.__tgDraft)
        keyboard.sendInput(Buffer.from('\r'))
        assert.ok(!keyboard.__tgDraft)

        // Mouse, scroll and focus reports from a full-screen app are not typing: no draft, no quiet wait.
        const tui = pane('waiting')
        inbox.watchInput(tui)
        tui.sendInput('\x1b[<35;10;5M')
        tui.sendInput('\x1b[I')
        tui.sendInput('\x1b[<64;3;3M\x1b[O')
        assert.ok(!tui.__tgDraft && !tui.__tgTyped)
        tui.sendInput('\x1b[A')
        assert.ok(!tui.__tgDraft)

        // A pane wrapped by an older version is wrapped again; the old wrapper's draft logic no longer runs.
        const old = pane('waiting')
        const orig = old.sendInput
        old.__tgInputWatched = true
        old.sendInput = function (d) {
            if (!this.__tgSaying) this.__tgDraft = true
            return orig.call(this, d)
        }
        inbox.watchInput(old)
        old.sendInput('\x1b[I')
        assert.ok(!old.__tgDraft, 'the old wrapper set a draft')
        assert.deepStrictEqual(old.sent, ['\x1b[I'])

        // The nudge goes only into a drawn, empty input box: a resumed Claude shows its idle title before its box takes
        // keys. No screen, or not the box yet: nothing typed, and it looks again later.
        for (const screen of [null, ['  Loading…']]) {
            const starting = pane('waiting')
            starting.__screen = screen
            inbox.watchInput(starting)
            await inbox.onAgent(starting)
            assert.deepStrictEqual(starting.sent, [], 'no box on screen: no nudge')
            assert.strictEqual(starting.__tgNudged, undefined, 'and not marked done')
            starting.__screen = box
            await inbox.onAgent(starting)
            await wait(200)
            assert.ok(starting.sent[0]?.startsWith(NUDGE), 'the box is up: nudged')
        }
        // An Enter the box did not take (a Claude that just started read text and Enter as one paste): pressed again
        // while the text is still in the box, twice at most; not again once it is gone.
        assert.strictEqual(inBox(['─'.repeat(9), '❯ [tabby inbox] new messages (in your', '─'.repeat(9)], NUDGE + ' (in your context'), true)
        assert.strictEqual(inBox(box, NUDGE), false, 'an empty box')
        assert.strictEqual(inBox(null, NUDGE), false, 'no screen: taken')
        assert.strictEqual(inBox(['❯ [tabby inbox] new messages (in your', '● ok', ...box], NUDGE + ' (in your context'), false, 'a sent prompt above the box')
        // The user typing while it waits ends the retries: an Enter then would send their text.
        const user = { sent: [], sendInput (d) { this.sent.push(d) } }
        const sending = inbox.typeIn(user, 'hello', { submitted: () => false })
        await wait(400)
        user.__tgTyped = Date.now()
        await sending
        assert.deepStrictEqual(user.sent, ['hello', '\r'], 'no Enter after the user typed')
        const stuck = { sent: [], sendInput (d) { this.sent.push(d) } }
        let takes = 2
        await inbox.typeIn(stuck, 'hello', { submitted: () => --takes <= 0 })
        assert.deepStrictEqual(stuck.sent, ['hello', '\r', '\r'], 'taken after one more Enter')
        const never = { sent: [], sendInput (d) { this.sent.push(d) } }
        await inbox.typeIn(never, 'hello', { submitted: () => false })
        assert.deepStrictEqual(never.sent, ['hello', '\r', '\r', '\r'], 'two more Enters at most')
        const fine = { sent: [], sendInput (d) { this.sent.push(d) } }
        await inbox.typeIn(fine, 'hello', { submitted: () => true })
        assert.deepStrictEqual(fine.sent, ['hello', '\r'], 'taken: no more')

        // A sleeping tab: no nudge into its shell; it comes once the tab is awake.
        const asleep = pane('waiting')
        asleep.__tgSleep = { resume: 'claude --resume ' + id }
        inbox.watchInput(asleep)
        await inbox.onAgent(asleep)
        assert.deepStrictEqual(asleep.sent, [])

        // No session id: not queued, so say() types it as before.
        const unknown = pane('waiting')
        unknown.__tgInfo.sessionId = null
        assert.strictEqual(await inbox.deliver(unknown, 'x'), null)

        // Two senders at once type one after the other: text, Enter, text, Enter; the count is back to 0 after.
        const two = { sent: [], sendInput (d) { this.sent.push(d) } }
        const both = Promise.all([inbox.typeIn(two, '/compact'), inbox.typeIn(two, 'hello')])
        assert.strictEqual(two.__tgTypingIn, 2, 'both counted while queued')
        await both
        assert.deepStrictEqual(two.sent, ['/compact', '\r', 'hello', '\r'])
        assert.strictEqual(two.__tgTypingIn, 0)
        console.log('test-inbox: all passed')
    } finally {
        inbox.dispose()
        fs.rmSync(process.env.CLAUDE_CONFIG_DIR, { recursive: true, force: true })
    }
})().catch(e => {
    console.error(e)
    process.exit(1)
})
