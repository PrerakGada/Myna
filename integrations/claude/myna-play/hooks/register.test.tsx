import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { boldClaims, chatText, costOf, costLine, DEFAULTS, parseFrame, readOptions, sentenceAround, usd } from './register'

const REPLY =
  'Checked the dialog and its parent layout. **The button sits outside the flex row, so it never gets width.** ' +
  'The fix is one line in the parent, and nothing else in the screen depends on it. **Why:** see above.'

// A turn ends with `text` as its answer.
const answered = ($: { turn: { complete: (i: { answer: string; durationMs: number; isAborted: boolean; turnId: string; reason: 'answer' }) => Promise<unknown> } }, text = REPLY) =>
  $.turn.complete({ answer: text, durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })

const CLAIM = 'The button sits outside the flex row, so it never gets width.'

// A fake Myna daemon: records each request and answers /status from `player`.
function fakeMyna(on: On, { messages = true } = {}) {
  const sent: { path: string; text?: string }[] = []
  const toasts: string[] = []
  const player = { state: 'idle' }
  on('http.fetch', async (_$, e) => {
    const path = new URL(e.url).pathname
    const body = e.init?.body ? (JSON.parse(e.init.body) as { text?: string }) : {}
    if (path !== '/status') sent.push({ path, text: body.text })
    if (path === '/speak') player.state = 'playing'
    if (path === '/pause') player.state = 'paused'
    if (path === '/resume') player.state = 'playing'
    if (path === '/stop') player.state = 'idle'
    const text = path === '/status' ? JSON.stringify({ state: player.state }) : '{"ok":true}'
    return { value: { status: 200, ok: true, headers: {}, text } }
  })
  on('ui.toast', async (_$, e, next) => {
    toasts.push(String(e.text))
    return next(e)
  })
  on('ui.render', { component: 'AssistantMessage' }, async () => ({ type: 'engine', ref: 0 }))
  // Beneath Myna's turn.complete hook; a reply only gets controls once a turn ended with it.
  on('turn.complete', async (_$, e) => ({ text: e.answer }))
  // A turn's end can start naming; an empty conversation stops it there.
  if (messages) on('session.messages', async () => ({ value: [] }))
  mock.store(on)
  const clock = mock.clock(on)
  return { sent, toasts, player, clock }
}

// A fake GET /reading/events: frames handed to `push` reach the mod's curl.
// The stream stays open, like the daemon's, until the test ends.
function fakeFeed(on: On) {
  const frames: string[] = []
  const argv: string[][] = []
  let wake = () => {}
  on('process.spawn', async function* (_$, e) {
    argv.push([...e.argv])
    for (;;) {
      while (frames.length) yield { stream: 'stdout' as const, text: frames.shift() ?? '' }
      await new Promise<void>(resolve => (wake = resolve))
    }
  })
  const push = (event: string, data: object) => {
    frames.push(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    wake()
  }
  return { push, argv }
}

// Lets the feed run until `probe` finds something, or gives up.
async function eventually<T>(clock: { advance: (ms: number) => Promise<unknown> }, probe: () => Promise<T | undefined>) {
  for (let n = 0; n < 30; n++) {
    const found = await probe()
    if (found !== undefined) return found
    await clock.advance(10)
  }
  return undefined
}

const SPOKEN =
  'Checked the dialog and its parent layout. The button sits outside the flex row, so it never gets width. ' +
  'The fix is one line in the parent, and nothing else in the screen depends on it. Why: see above.'

test('feed frames parse; comments and broken data are skipped', async () => {
  expect(parseFrame('event: word\ndata: {"id":"r-1","at":[4,10]}')).toEqual({ event: 'word', data: { id: 'r-1', at: [4, 10] } })
  expect(parseFrame('retry: 2000\nevent: snapshot\ndata: {"reading":null}')).toEqual({ event: 'snapshot', data: { reading: null } })
  expect(parseFrame(': ping')).toBe(null)
  expect(parseFrame('event: word\ndata: {oops')).toBe(null)
})

test('the strip shows the sentence holding the word, cut long ones', async () => {
  const at = SPOKEN.indexOf('button')
  const got = sentenceAround(SPOKEN, [at, at + 6])
  expect(got.text).toBe('The button sits outside the flex row, so it never gets width.')
  expect(got.text.slice(...got.range)).toBe('button')

  const long = 'word '.repeat(200) + 'target ' + 'word '.repeat(200)
  const t = long.indexOf('target')
  const cut = sentenceAround(long, [t, t + 6], 40)
  expect(cut.text.startsWith('…') && cut.text.endsWith('…')).toBe(true)
  expect(cut.text.length).toBeLessThan(100)
  expect(cut.text.slice(...cut.range)).toBe('target')
})

test('chat text keeps the newest part of a long conversation', async () => {
  const long = 'x'.repeat(300_000)
  const text = chatText([
    { role: 'user', text: 'FIRST ' + long, toolUses: [] },
    { role: 'assistant', text: 'LAST ' + long, toolUses: [] },
  ])
  expect(text.length).toBe(400_000)
  expect(text).toContain('LAST')
  expect(text).not.toContain('FIRST')
})

test('summary cost is priced at the chosen model\'s API rates', async () => {
  const million = { input_tokens: 1_000_000, output_tokens: 100_000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
  expect(costOf(million, 'claude-sonnet-5-5').usd).toBe(3)
  expect(usd(costOf(million, 'claude-haiku-5-5').usd)).toBe('$0.150')
  const small = costOf({ input_tokens: 2400, output_tokens: 120, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, 'claude-sonnet-5-5')
  expect(usd(small.usd)).toBe('$0.0060')
  expect(costLine(small, 'usd+inr')).toBe('↑2,400 / ↓120 · ≈ $0.0060 · ₹0.57')
  expect(costLine({ ...small, reused: true }, 'usd+inr')).toBe('↑2,400 / ↓120 · ≈ $0.0060 · ₹0.57 · reused')
  expect(costLine(small, 'usd')).toBe('↑2,400 / ↓120 · ≈ $0.0060')
  expect(costLine(small, 'off')).toBe('')
})

test('options: Haiku, no naming and no cost line unless chosen; unknown values fall back', async () => {
  expect(readOptions(undefined)).toEqual(DEFAULTS)
  expect(DEFAULTS).toEqual({ model: 'claude-haiku-5-5', nameSessions: false, costLine: 'off' })
  expect(readOptions({ model: 'claude-sonnet-5-5', nameSessions: true, costLine: 'usd+inr' })).toEqual({
    model: 'claude-sonnet-5-5',
    nameSessions: true,
    costLine: 'usd+inr',
  })
  expect(readOptions({ model: 'claude-opus-9', nameSessions: 'yes', costLine: 'eur' })).toEqual(DEFAULTS)
})

test('bold claims match Myna: labels dropped, code ignored, full stops added', async () => {
  expect(boldClaims(REPLY)).toBe(CLAIM)
  expect(boldClaims('Use `**kwargs` here. **This is the claim**')).toBe('This is the claim.')
  expect(boldClaims('Plain reply with no emphasis.')).toBe(null)
})

for (const surface of ['terminal', 'desktop'] as const) {
  test(`no controls under narration between tool calls, until a turn ends with it (${surface})`, async ($, on) => {
    fakeMyna(on)
    const ui = await $.ui.mount({
      plugin: 'myna-play',
      surface,
      component: 'AssistantMessage',
      props: { text: REPLY, isFirstOfReply: true },
    })
    expect(await ui.find({ type: 'Text', text: 'Myna controls' })).toBe(undefined)
    await answered($)
    expect(await ui.find({ type: 'Text', text: 'Myna controls' })).toBeDefined()
  })

  test(`the Myna controls row: header and five buttons (${surface})`, async ($, on) => {
    fakeMyna(on)
    await answered($)
    const ui = await $.ui.mount({
      plugin: 'myna-play',
      surface,
      component: 'AssistantMessage',
      props: { text: REPLY, isFirstOfReply: true },
    })
    expect(await ui.find({ type: 'Text', text: 'Myna controls' })).toBeDefined()
    for (const key of ['myna-play', 'myna-bold', 'myna-summary', 'myna-chat', 'myna-queue', 'myna-pause', 'myna-stop']) {
      expect(await ui.find({ key })).toBeDefined()
    }
  })

  test(`Play, Bold, Pause, Resume, Stop reach Myna (${surface})`, async ($, on) => {
    const { sent, toasts } = fakeMyna(on)
    await answered($)
    const ui = await $.ui.mount({
      plugin: 'myna-play',
      surface,
      component: 'AssistantMessage',
      props: { text: REPLY, isFirstOfReply: true },
    })
    await ui.press({ key: 'myna-play' })
    await ui.press({ key: 'myna-bold' })
    await ui.press({ key: 'myna-pause' })
    await ui.press({ key: 'myna-pause' })
    await ui.press({ key: 'myna-stop' })

    expect(sent).toEqual([
      { path: '/speak', text: REPLY },
      { path: '/speak', text: CLAIM },
      { path: '/pause', text: undefined },
      { path: '/resume', text: undefined },
      { path: '/stop', text: undefined },
    ])
    expect(toasts).toEqual([
      'Myna is reading',
      'Myna is reading',
      'Myna paused',
      'Myna resumed',
      'Myna stopped, queue cleared',
    ])
  })

  test(`Queue plays at once when idle, waits while reading, Stop clears it (${surface})`, async ($, on) => {
    const { sent, toasts } = fakeMyna(on)
    await answered($)
    const ui = await $.ui.mount({
      plugin: 'myna-play',
      surface,
      component: 'AssistantMessage',
      props: { text: REPLY, isFirstOfReply: true },
    })
    await ui.press({ key: 'myna-queue' })
    await ui.press({ key: 'myna-queue' })
    await ui.press({ key: 'myna-queue' })
    expect(sent.filter(s => s.path === '/speak')).toHaveLength(1)
    expect(toasts.slice(1)).toEqual(['Queued for Myna (1 waiting)', 'Queued for Myna (2 waiting)'])
    expect(await ui.find({ type: 'Text', text: /2 queued/ })).toBeDefined()

    await ui.press({ key: 'myna-stop' })
    expect(await ui.find({ type: 'Text', text: /queued/ })).toBe(undefined)
  })

  test(`the queue moves on by itself once Myna goes idle (${surface})`, async ($, on) => {
    on('command.register', async () => ({ value: { command: 'myna' } }))
    on('session.start', async (_$, e) => ({ cwd: e.cwd }))
    const { sent, player, clock } = fakeMyna(on)
    await $.session.start({ cwd: '/tmp', surface, isInteractive: true })
    await answered($)
    const ui = await $.ui.mount({
      plugin: 'myna-play',
      surface,
      component: 'AssistantMessage',
      props: { text: REPLY, isFirstOfReply: true },
    })
    await ui.press({ key: 'myna-play' })
    await ui.press({ key: 'myna-queue' })
    await clock.advance(3000)
    expect(sent.filter(s => s.path === '/speak')).toHaveLength(1)

    player.state = 'idle'
    await clock.advance(1500)
    expect(sent.filter(s => s.path === '/speak')).toHaveLength(2)
    expect(await ui.find({ type: 'Text', text: /queued/ })).toBe(undefined)
  })

  test(`Summary and Chat make one Haiku call each and read the result (${surface})`, async ($, on) => {
    const { sent } = fakeMyna(on, { messages: false })
    const asked: { model: string; prompt: string }[] = []
    const usage = { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
    on('model.complete', async (_$, e) => {
      asked.push({ model: e.model, prompt: e.prompt })
      const text = e.prompt.includes('Summarise a conversation') ? 'You asked for Myna buttons.' : 'The button had no width.'
      return { value: { isAnswered: true, text, usage } }
    })
    on('session.messages', async () => ({
      value: [
        { role: 'user', text: 'Add Myna buttons', toolUses: [] },
        { role: 'assistant', text: REPLY, toolUses: [{ tool_use_id: 't1', tool: 'Bash', input: {} }] },
      ],
    }))
    await answered($)
    const ui = await $.ui.mount({
      plugin: 'myna-play',
      surface,
      component: 'AssistantMessage',
      props: { text: REPLY, isFirstOfReply: true },
    })
    await ui.press({ key: 'myna-summary' })
    await ui.press({ key: 'myna-summary' })
    await ui.press({ key: 'myna-chat' })

    expect(asked.map(a => a.model)).toEqual(['claude-haiku-5-5', 'claude-haiku-5-5'])
    expect(asked[0]?.prompt).toContain(REPLY)
    expect(asked[1]?.prompt).toContain('Person: Add Myna buttons')
    expect(asked[1]?.prompt).toContain('[Assistant used: Bash]')
    expect(sent.map(s => s.text)).toEqual([
      'The button had no width.',
      'The button had no width.',
      'You asked for Myna buttons.',
    ])
  })

  test(`icons only, each with its name on hover; short label when narrow (${surface})`, async ($, on) => {
    fakeMyna(on)
    await answered($)
    const ui = await $.ui.mount({
      plugin: 'myna-play',
      surface,
      component: 'AssistantMessage',
      props: { text: REPLY, isFirstOfReply: true },
      viewport: { columns: 40, rows: 30 },
    })
    expect(await ui.find({ type: 'Text', text: /^Myna$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Myna controls/ })).toBe(undefined)
    const buttons = await ui.findAll({ type: 'Button' })
    expect(buttons).toHaveLength(7)
    for (const name of ['Play', 'Bold claims', 'Summary', 'Chat summary', 'Queue', 'Pause / resume', 'Stop']) {
      expect(await ui.find({ type: 'Text', text: name })).toBeDefined()
    }
  })

  test(`short narration gets no controls (${surface})`, async ($, on) => {
    fakeMyna(on)
    const ui = await $.ui.mount({
      plugin: 'myna-play',
      surface,
      component: 'AssistantMessage',
      props: { text: 'Checking the dialog.', isFirstOfReply: true },
    })
    expect(await ui.find({ key: 'myna-play' })).toBe(undefined)
  })

  test(`Summary, Bold and Chat show what Myna read under the row; replay and hide (${surface})`, async ($, on) => {
    const { sent } = fakeMyna(on, { messages: false })
    const usage = { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
    on('model.complete', async (_$, e) => {
      const text = e.prompt.includes('Summarise a conversation') ? 'You asked for Myna buttons.' : 'The button had no width.'
      return { value: { isAnswered: true, text, usage } }
    })
    on('session.messages', async () => ({ value: [{ role: 'user', text: 'Add Myna buttons', toolUses: [] }] }))
    await answered($)
    const ui = await $.ui.mount({
      plugin: 'myna-play',
      surface,
      component: 'AssistantMessage',
      props: { text: REPLY, isFirstOfReply: true },
    })
    expect(await ui.find({ key: 'myna-transcript' })).toBe(undefined)

    await ui.press({ key: 'myna-summary' })
    expect(await ui.find({ key: 'myna-transcript' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Summary · what Myna read/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'The button had no width.' })).toBeDefined()

    await ui.press({ key: 'myna-replay' })
    expect(sent.at(-1)).toEqual({ path: '/speak', text: 'The button had no width.' })

    await ui.press({ key: 'myna-bold' })
    expect(await ui.find({ type: 'Text', text: /Bold claims · what Myna read/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: CLAIM })).toBeDefined()

    await ui.press({ key: 'myna-chat' })
    expect(await ui.find({ type: 'Text', text: 'You asked for Myna buttons.' })).toBeDefined()

    await ui.press({ key: 'myna-hide' })
    expect(await ui.find({ key: 'myna-transcript' })).toBe(undefined)
  })

  test(`Play and Queue show no transcript box (${surface})`, async ($, on) => {
    fakeMyna(on)
    await answered($)
    const ui = await $.ui.mount({
      plugin: 'myna-play',
      surface,
      component: 'AssistantMessage',
      props: { text: REPLY, isFirstOfReply: true },
    })
    await ui.press({ key: 'myna-play' })
    await ui.press({ key: 'myna-queue' })
    expect(await ui.find({ key: 'myna-transcript' })).toBe(undefined)
  })

  test(`a summary box shows no cost unless the person asks for it (${surface})`, async ($, on) => {
    fakeMyna(on)
    const usage = { input_tokens: 2400, output_tokens: 120, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
    on('model.complete', async () => ({ value: { isAnswered: true, text: 'The button had no width.', usage } }))
    await answered($)
    const ui = await $.ui.mount({
      plugin: 'myna-play',
      surface,
      component: 'AssistantMessage',
      props: { text: REPLY, isFirstOfReply: true },
    })
    await ui.press({ key: 'myna-summary' })
    expect(await ui.find({ type: 'Text', text: 'The button had no width.' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /≈ \$/ })).toBe(undefined)
    await ui.press({ key: 'myna-bold' })
    expect(await ui.find({ type: 'Text', text: 'free, no Claude call' })).toBe(undefined)
  })

  test(`Sonnet, when chosen, is the model Summary calls (${surface})`, { options: { model: 'claude-sonnet-5-5' } }, async ($, on) => {
    fakeMyna(on)
    const models: string[] = []
    const usage = { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
    on('model.complete', async (_$, e) => {
      models.push(e.model)
      return { value: { isAnswered: true, text: 'Short.', usage } }
    })
    await answered($)
    const ui = await $.ui.mount({
      plugin: 'myna-play',
      surface,
      component: 'AssistantMessage',
      props: { text: REPLY, isFirstOfReply: true },
    })
    await ui.press({ key: 'myna-summary' })
    expect(models).toEqual(['claude-sonnet-5-5'])
  })

  test(`each summary shows ↑/↓ tokens and its cost in the header, when asked (${surface})`, { options: { model: 'claude-sonnet-5-5', costLine: 'usd+inr' } }, async ($, on) => {
    fakeMyna(on)
    const usage = { input_tokens: 2400, output_tokens: 120, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
    on('model.complete', async () => ({ value: { isAnswered: true, text: 'The button had no width.', usage } }))
    on('command.register', async () => ({ value: { command: 'myna' } }))
    on('session.start', async (_$, e) => ({ cwd: e.cwd }))
    await $.session.start({ cwd: '/tmp', surface, isInteractive: true })
    await answered($)
    const ui = await $.ui.mount({
      plugin: 'myna-play',
      surface,
      component: 'AssistantMessage',
      props: { text: REPLY, isFirstOfReply: true },
    })
    await ui.press({ key: 'myna-summary' })
    expect(await ui.find({ type: 'Text', text: '↑2,400 / ↓120 · ≈ $0.0060 · ₹0.57' })).toBeDefined()

    await ui.press({ key: 'myna-summary' })
    expect(await ui.find({ type: 'Text', text: /· reused$/ })).toBeDefined()

    await ui.press({ key: 'myna-bold' })
    expect(await ui.find({ type: 'Text', text: 'free, no Claude call' })).toBeDefined()
  })

  test(`Play lights the word being read in a strip under the row; pause dims it, end clears it (${surface})`, async ($, on) => {
    on('command.register', async () => ({ value: { command: 'myna' } }))
    on('session.start', async (_$, e) => ({ cwd: e.cwd }))
    const { clock } = fakeMyna(on)
    const { push, argv } = fakeFeed(on)
    await $.session.start({ cwd: '/tmp', surface, isInteractive: true })
    await answered($)
    const ui = await $.ui.mount({
      plugin: 'myna-play',
      surface,
      component: 'AssistantMessage',
      props: { text: REPLY, isFirstOfReply: true },
    })
    await eventually(clock, async () => (argv.length ? true : undefined))
    expect(argv[0]?.at(-1)).toBe('http://127.0.0.1:8766/reading/events')
    expect(await ui.find({ key: 'myna-now' })).toBe(undefined)

    const at = SPOKEN.indexOf('button')
    push('snapshot', { reading: null })
    push('start', { id: 'r-1', text: REPLY, spoken: SPOKEN })
    push('word', { id: 'r-1', i: 7, src: [REPLY.indexOf('button'), REPLY.indexOf('button') + 6], at: [at, at + 6] })
    expect(await eventually(clock, () => ui.find({ key: 'myna-now' }))).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^button$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^▶$/ })).toBeDefined()

    push('pause', { id: 'r-1', position_ms: 900 })
    expect(await eventually(clock, () => ui.find({ type: 'Text', text: /^⏸$/ }))).toBeDefined()

    push('end', { id: 'r-other', reason: 'finished' })  // someone else's read
    push('end', { id: 'r-1', reason: 'finished' })
    expect(await eventually(clock, async () => ((await ui.find({ key: 'myna-now' })) ? undefined : true))).toBe(true)
  })

  test(`a summary being read lights its word in the transcript box, not a strip (${surface})`, async ($, on) => {
    on('command.register', async () => ({ value: { command: 'myna' } }))
    on('session.start', async (_$, e) => ({ cwd: e.cwd }))
    const { clock } = fakeMyna(on)
    const { push } = fakeFeed(on)
    const usage = { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
    on('model.complete', async () => ({ value: { isAnswered: true, text: 'The button had no width.', usage } }))
    await $.session.start({ cwd: '/tmp', surface, isInteractive: true })
    await answered($)
    const ui = await $.ui.mount({
      plugin: 'myna-play',
      surface,
      component: 'AssistantMessage',
      props: { text: REPLY, isFirstOfReply: true },
    })
    await ui.press({ key: 'myna-summary' })
    push('start', { id: 'r-2', text: 'The button had no width.', spoken: 'The button had no width.' })
    push('word', { id: 'r-2', i: 1, src: [4, 10], at: [4, 10] })
    expect(await eventually(clock, () => ui.find({ type: 'Text', text: /^button$/ }))).toBeDefined()
    expect(await ui.find({ key: 'myna-transcript' })).toBeDefined()
    expect(await ui.find({ key: 'myna-now' })).toBe(undefined)
  })
}
