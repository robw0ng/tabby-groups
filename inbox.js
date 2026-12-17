const fs = require('fs')
const path = require('path')

/*
 * The inbox: a message for a Claude tab (tab-say, here or from a linked computer) is never typed over the user. It is
 * appended to <config>/tabby-groups/inbox/<session id>.jsonl, and the tabby-groups Claude plugin's inbox hook hands it
 * to Claude as context at its next step (a tool call, or a prompt). An idle Claude gets a short nudge typed in, but only
 * while it is not asking, nobody has typed in the last few seconds, and nothing is left unsent in its input box.
 */
const QUIET_MS = 3000
const WATCH_VERSION = 3
const NUDGE = '[tabby inbox] new messages'
const inboxDir = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(require('os').homedir(), '.claude'), 'tabby-groups', 'inbox')
const fileOf = id => path.join(inboxDir, id + '.jsonl')

/** `screenOf(pane)`: its last screen lines, to see Claude's input box (index.js); none: the nudge waits for a screen. */
function createInbox ({ app, isDisposed, queueRender = () => {}, screenOf = () => null }) {
    const timers = new Map()

    /** Notes when anyone types into the pane (Tabby's keys and tabby-remote's both go through sendInput), and a draft. */
    function watchInput (pane) {
        if (pane.__tgInputWatched === WATCH_VERSION || typeof pane.sendInput !== 'function') {
            return
        }
        // An older wrapper took mouse and focus codes for a draft, or missed Tabby's Buffer keys: its flag is not to be trusted.
        if (pane.__tgInputWatched) {
            pane.__tgDraft = false
        }
        pane.__tgInputWatched = WATCH_VERSION
        // Wrapped once from the original: a reload replaces this wrapper instead of stacking another (an older one
        // under it is muted by __tgSaying while it runs).
        const send = pane.__tgSendOrig ??= pane.sendInput.bind(pane)
        pane.sendInput = data => {
            const saying = pane.__tgSaying
            // Tabby's own keyboard sends a Buffer, tabby-remote and pastes a string: both count.
            const text = typeof data === 'string' ? data : data instanceof Uint8Array ? Buffer.from(data).toString('utf8') : ''
            // Escape codes are the terminal talking (mouse, scroll, focus in a full-screen app), not typing.
            const keys = text ? text.replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1bO./g, '') : ''
            if (!saying && keys) {
                pane.__tgTyped = Date.now()
                // Enter sends the box; Ctrl+C or Esc empties it. Anything else may leave text in it.
                const last = Math.max(keys.lastIndexOf('\r'), keys.lastIndexOf('\x03'), keys === '\x1b' ? 0 : -1)
                pane.__tgDraft = last >= 0 ? keys.slice(last + 1).length > 0 : true
                flushLater(pane)
            }
            pane.__tgSaying = true
            try {
                return send(data)
            } finally {
                pane.__tgSaying = saying
            }
        }
    }

    // One sender at a time per pane: each waits for the one before (text, pause, Enter), so two never interleave.
    // __tgTypingIn counts the senders typing or queued, for the checks that hold back (a nudge, a slash command).
    // `submitted()`: whether the box took it. A Claude that just started took text and Enter as one paste, so the Enter
    // became a new line and the nudge sat unsent; while it is not taken, Enter goes again, twice at most (an Enter into
    // an empty box does nothing).
    const typeIn = (pane, text, { submitted } = {}) => {
        pane.__tgTypingIn = (pane.__tgTypingIn || 0) + 1
        const run = async () => {
            pane.__tgSaying = true
            try {
                // Text and Enter in one write reads as a paste to Claude Code, which then takes the Enter as a new line.
                pane.sendInput(String(text).replace(/\r?\n/g, ' '))
                await new Promise(r => setTimeout(r, 150))
                pane.sendInput('\r')
            } finally {
                pane.__tgSaying = false
            }
            // The user's keys count as theirs again while it waits; one of theirs ends the retries (an Enter now would
            // send what they typed).
            const typed = pane.__tgTyped
            try {
                for (let retry = 0; submitted && retry < 2; retry++) {
                    await new Promise(r => setTimeout(r, 1000))
                    if (submitted() || pane._destroyCalled || pane.__tgTyped !== typed) {
                        break
                    }
                    pane.__tgSaying = true
                    try {
                        pane.sendInput('\r')
                    } finally {
                        pane.__tgSaying = false
                    }
                }
            } finally {
                pane.__tgTypingIn--
            }
        }
        const done = (pane.__tgTypeQueue ?? Promise.resolve()).then(run, run)
        pane.__tgTypeQueue = done.catch(() => {})
        return done
    }

    // The inbox's last change, or null when empty: a session without the hook keeps its file, and is nudged once per change.
    const pending = id => {
        try {
            const st = fs.statSync(fileOf(id))
            return st.size > 0 ? `${st.mtimeMs} ${st.size}` : null
        } catch {
            return null
        }
    }

    /** Types the nudge when the pane is idle and clear; otherwise looks again once typing pauses or the state changes. */
    async function flush (pane) {
        watchInput(pane) // a pane open before a reload still runs the old wrapper until here
        const id = pane.__tgInfo?.sessionId
        const change = id && pending(id)
        if (isDisposed() || !change || pane.__tgNudged === change) {
            return
        }
        const agent = pane.__tgInfo.agent
        const quietFor = Date.now() - (pane.__tgTyped ?? 0)
        // A menu or a permission prompt takes keys as answers; a question asked in plain text waits at a normal prompt.
        const answering = agent?.asking && agent.asking.source !== 'text'
        // A sleeping tab gets it once awake (onAgent then).
        if (pane.__tgSleep || agent?.state !== 'waiting' || answering || pane.__tgDraft) {
            return
        }
        // Another sender is typing: look again once it is done.
        if (pane.__tgTypingIn) {
            return flushLater(pane)
        }
        if (quietFor < QUIET_MS) {
            return flushLater(pane, QUIET_MS - quietFor)
        }
        // Only into Claude's own input box, drawn and empty: a resumed Claude shows its idle title before its box takes
        // keys, and keys typed then were lost with the nudge marked done. Looks again for about a minute.
        if (pane.__tgNudgeFor !== change) {
            pane.__tgNudgeFor = change
            pane.__tgNudgeTries = 0
        }
        if (!emptyPrompt(screenOf(pane))) {
            pane.__tgNudgeTries++
            return pane.__tgNudgeTries <= 20 ? flushLater(pane) : undefined
        }
        pane.__tgNudged = change
        const nudge = `${NUDGE} (in your context; if not, read ${fileOf(id)})`
        await typeIn(pane, nudge, { submitted: () => !inBox(screenOf(pane), nudge) })
    }
    function flushLater (pane, ms = QUIET_MS) {
        clearTimeout(timers.get(pane))
        timers.set(pane, setTimeout(() => {
            timers.delete(pane)
            flush(pane)
        }, ms))
    }

    /**
     * Puts `text` in the inbox of the Claude in `pane` and delivers or nudges as it can: 'inbox', or null without a session
     * id. `id`: the session, when the pane does not run it now (a sleeping tab: the nudge comes once it is up).
     */
    async function deliver (pane, text, id = pane.__tgInfo?.sessionId) {
        if (!id || !/^[0-9a-f-]{36}$/i.test(id)) {
            return null
        }
        fs.mkdirSync(inboxDir, { recursive: true })
        fs.appendFileSync(fileOf(id), JSON.stringify({ text: String(text), at: Date.now() }) + '\n')
        queueRender(pane) // the tab's mail badge
        await flush(pane)
        return 'inbox'
    }

    /** A tab's Claude changed state (agent.js): an idle one may take its nudge now. */
    const onAgent = t => (t.getAllTabs?.() ?? [t]).forEach(p => flush(p))

    const dispose = () => timers.forEach(clearTimeout)
    /** Whether the Claude in `pane` has messages its hook has not taken yet: the tab shows a mail badge. */
    const unread = pane => !!(pane.__tgInfo?.sessionId && pending(pane.__tgInfo.sessionId))

    return { watchInput, deliver, typeIn, onAgent, unread, dispose }
}

/**
 * Whether Claude Code's screen (its last lines) still shows `text` typed in its input box: the "❯" line right under
 * the box's top rule, with the text's start (the box wraps a long one; a sent prompt shown above the box does not
 * count). Gone once Claude took it. No screen: not known, so taken.
 */
function inBox (screen, text) {
    const start = String(text).replace(/\s+/g, ' ').trim().slice(0, 24)
    const lines = screen ?? []
    return !!start && lines.some((l, i) => /^\s*─{8,}/.test(lines[i - 1] ?? '') && /^\s*❯\s/.test(l) && l.replace(/\s+/g, ' ').includes(start))
}

/**
 * Whether Claude Code's screen (its last lines, top to bottom) shows its input box empty: a line that is only "❯"
 * between two horizontal rules, and no vim normal mode. A picker the user opened (/resume, /model) or text in the box
 * replaces or fills that line.
 */
function emptyPrompt (screen) {
    // A rule may carry the session's name ("──── name ─").
    const rule = l => /^\s*─{8,}/.test(l ?? '')
    const lines = screen ?? []
    return !lines.some(l => /-- NORMAL --/.test(l))
        && lines.some((l, i) => rule(lines[i - 1]) && /^\s*❯\s*$/.test(l) && rule(lines[i + 1]))
}

/**
 * Why a Claude pane cannot take a typed slash command now, or null when it can: it must wait idle at its prompt, ask
 * nothing (a menu, a permission, or a question in its text: the user answers those), not be compacting, have nothing
 * typed in its box, have had no typing for QUIET_MS, have nobody typing into it now, and (`screen`, its last lines)
 * show its input box empty. Stricter than the nudge, which only goes into the inbox.
 */
function whyNotReady (pane, now = Date.now(), screen) {
    const agent = pane.__tgInfo?.agent
    // The screen is the witness for the box: the typed-keys guess (__tgDraft) stays set after text cleared with
    // Backspace or Ctrl+U, so an empty box on screen wins over it.
    const empty = emptyPrompt(screen)
    return agent?.asking ? 'is waiting on a question or a permission'
        : agent?.compacting ? 'is compacting'
            : agent?.state !== 'waiting' ? 'is working'
                : pane.__tgDraft && !empty ? 'has unsent text in its input box'
                    : pane.__tgTypingIn || now - (pane.__tgTyped ?? 0) < QUIET_MS ? 'is being typed in'
                        : !empty ? 'does not show an empty input box (a menu or text is open there)' : null
}

/**
 * Why a shell's screen (its last lines) is not at a bare prompt, or null when it is: its own prompt, nothing typed after
 * it. `kind`: the shell (processes.js SHELLS). PowerShell's "PS <folder>>" and cmd's "C:\…>" are matched whole, so a
 * REPL ("> ", ">>> ") or an ssh session ("$") running in them never passes; another shell ends in "$", "#", "%", "❯"
 * or "λ" (not ">", a REPL's).
 */
function notAtPrompt (screen, kind) {
    const last = (screen ?? []).at(-1) ?? ''
    const prompt = kind === 'pwsh' || kind === 'powershell' ? /^PS [^>]*>\s*$/ : kind === 'cmd' ? /^[A-Za-z]:\\[^>]*>\s*$/ : /[$#%❯λ]\s*$/
    return prompt.test(last) ? null : 'is not at a bare shell prompt (text typed there and not sent, or a program running)'
}

module.exports = { createInbox, inboxDir, NUDGE, whyNotReady, emptyPrompt, inBox, notAtPrompt }
