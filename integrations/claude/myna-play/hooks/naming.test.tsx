import { expect, mock, test } from 'claude-code/testing'
import type { On, SessionMessage } from 'claude-code'

import { ALL_ICONS, cleanName, ICONS, leadingIcon, oneLine, oneLiners, promptText } from './naming'

const usage = { input_tokens: 3000, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }

const SESSION: SessionMessage[] = [
  { role: 'user', text: 'Fix the Myna mod summary box', toolUses: [] },
  { role: 'assistant', text: 'Done.\n\n**In one line:** Fixed the **summary box** spacing.', toolUses: [] },
  { role: 'user', text: '', toolUses: [], toolResults: [{ tool_use_id: 'a', text: 'file body', isError: false, result: null }] },
  { role: 'user', text: '<local-command-stdout>Reloaded</local-command-stdout>', toolUses: [] },
  { role: 'user', text: 'Now name sessions automatically', toolUses: [] },
]

// The model, the session, /rename and the desktop app's session tools, all
// faked. `at.prompts` is how many prompts the person has sent so far;
// `at.app` true is the desktop app, whose session tools answer; false, the
// default, is a terminal, where they aren't there.
function fake(on: On, store: Record<string, unknown> = {}) {
  const asked: string[] = []
  const renamed: string[] = []
  const colored: string[] = []
  const inApp: string[] = []
  const at = { prompts: 1, app: false }
  on('mcp.call', async (_$, e) => {
    if (!at.app) throw new Error('no MCP server ccd_session_mgmt')
    if (e.server === 'ccd_session_mgmt' && e.tool === 'set_session_title') inApp.push(String(e.args.title))
    return { value: { content: [], isError: false } }
  })
  on('session.messages', async () => ({ value: SESSION }))
  on('session.id', async () => ({ value: 's1' }))
  on('session.turns', async () => ({ value: at.prompts }))
  on('model.complete', async (_$, e) => {
    asked.push(e.prompt)
    return { value: { isAnswered: true, text: 'Myna mod: session names.', usage } }
  })
  on('command.run', { command: 'rename' }, async (_$, e) => {
    renamed.push(e.args)
    return { text: '' }
  })
  on('command.run', { command: 'color' }, async (_$, e) => {
    colored.push(e.args)
    return { text: '' }
  })
  on('command.register', async () => ({ value: { command: 'myna' } }))
  on('session.start', async (_$, e) => ({ cwd: e.cwd }))
  on('turn.complete', async (_$, e) => ({ text: e.answer }))
  on('http.fetch', async () => ({ value: { status: 200, ok: true, headers: {}, text: '{"ok":true}' } }))
  mock.store(on, store)
  const clock = mock.clock(on)
  return { asked, renamed, colored, inApp, clock, at }
}

// Naming is off unless the person turns it on (userConfig `nameSessions`).
const NAMING = { options: { nameSessions: true } }

const ended = (n: number) => ({ answer: 'Done.', durationMs: 1000, isAborted: false, turnId: `t${n}`, reason: 'answer' as const })

test('the namer reads typed prompts and Claude\'s one-line recaps, nothing else', async () => {
  expect(SESSION.map(promptText).filter(Boolean)).toEqual(['Fix the Myna mod summary box', 'Now name sessions automatically'])
  expect(oneLiners(SESSION)).toEqual(['Fixed the summary box spacing.'])
  expect(oneLine('**Fixed** the `bug`\n\nand shipped')).toBe('Fixed the bug and shipped')
})

test('icons: one code point each, four per colour, none twice; emoji leave model names', async () => {
  expect(Object.values(ICONS).every(list => list.length === 4)).toBe(true)
  expect(new Set(ALL_ICONS).size).toBe(ALL_ICONS.length)
  expect(ALL_ICONS.every(icon => [...icon].length === 1)).toBe(true)
  expect(leadingIcon('🚀 Launch prep')).toBe('🚀')
  expect(leadingIcon('Launch prep')).toBe(null)
  expect(cleanName('🐳 Myna mod: session names.')).toBe('Myna mod: session names')
})

for (const surface of ['terminal', 'desktop'] as const) {
  test(`the first turn names the session through /rename and gives it a colour (${surface})`, NAMING, async ($, on) => {
    const { asked, renamed, colored, clock } = fake(on)
    await $.session.start({ cwd: '/tmp', surface, isInteractive: true })
    await $.turn.complete(ended(1))
    await clock.advance(100)
    expect(asked[0]).toContain('- Now name sessions automatically')
    expect(asked[0]).toContain('- Fixed the summary box spacing.')
    expect(renamed).toEqual(['🐳 Myna mod: session names'])
    expect(colored).toEqual(['blue'])
  })

  test(`the name is looked at again every tenth prompt, and only renamed when it changed (${surface})`, NAMING, async ($, on) => {
    const { asked, renamed, colored, clock, at } = fake(on)
    await $.session.start({ cwd: '/tmp', surface, isInteractive: true })
    for (let n = 1; n <= 11; n++) {
      at.prompts = n
      await $.turn.complete(ended(n))
      await clock.advance(100)
    }
    // Prompt 1 names it; prompt 11 asks again, gets the same name, renames nothing.
    expect(asked).toHaveLength(2)
    expect(renamed).toEqual(['🐳 Myna mod: session names'])
    expect(colored).toEqual(['blue'])
  })

  test(`a turn without a new prompt does not bring the next look closer (${surface})`, NAMING, async ($, on) => {
    const { asked, clock, at } = fake(on)
    await $.session.start({ cwd: '/tmp', surface, isInteractive: true })
    // One prompt, then turns a background task started: still prompt 1.
    for (let n = 1; n <= 12; n++) {
      await $.turn.complete(ended(n))
      await clock.advance(100)
    }
    expect(asked).toHaveLength(1)
    at.prompts = 11
    await $.turn.complete(ended(13))
    await clock.advance(100)
    expect(asked).toHaveLength(2)
  })

  test(`a resumed session keeps its name and colour (${surface})`, NAMING, async ($, on) => {
    const kept = { name: 'Myna mod: session names', manual: false, namedAt: 1, color: 'blue', icon: '🫐' }
    const { asked, renamed, colored, clock, at } = fake(on, { 'name:s1': kept, nextColor: 4 })
    await $.session.start({ cwd: '/tmp', surface, isInteractive: true })
    at.prompts = 2
    await $.turn.complete(ended(1))
    await clock.advance(100)
    expect(asked).toHaveLength(0)
    // Its tenth prompt since the name: the namer hears the name it has and keeps it.
    at.prompts = 11
    await $.turn.complete(ended(2))
    await clock.advance(100)
    expect(asked).toHaveLength(1)
    expect(asked[0]).toContain('Current name: Myna mod: session names')
    expect(renamed).toEqual([])
    expect(colored).toEqual([])
  })

  test(`a session open before Myna kept names gets its icon at its next reply, and keeps its colour (${surface})`, NAMING, async ($, on) => {
    const { asked, renamed, colored, clock, at } = fake(on)
    await $.session.start({ cwd: '/tmp', surface, isInteractive: true })
    at.prompts = 20
    await $.turn.complete(ended(1))
    await clock.advance(100)
    // Its colour is unknown, so its icon comes from all of them.
    expect(asked).toHaveLength(1)
    expect(renamed).toEqual([`${ALL_ICONS[0]} Myna mod: session names`])
    expect(colored).toEqual([])
  })

  test(`a session named before icons gets its icon at its next reply, name and colour kept (${surface})`, NAMING, async ($, on) => {
    const kept = { name: 'Myna mod: session names', manual: false, namedAt: 1, color: 'red' }
    const { renamed, colored, clock, at } = fake(on, { 'name:s1': kept })
    await $.session.start({ cwd: '/tmp', surface, isInteractive: true })
    at.prompts = 2
    await $.turn.complete(ended(1))
    await clock.advance(100)
    expect(renamed).toEqual(['🍎 Myna mod: session names'])
    expect(colored).toEqual([])
  })

  test(`a name typed before icons gets its icon at the next reply, with no model call (${surface})`, NAMING, async ($, on) => {
    const kept = { name: 'My own name', manual: true, namedAt: null, color: 'green' }
    const { asked, renamed, colored, clock, at } = fake(on, { 'name:s1': kept })
    await $.session.start({ cwd: '/tmp', surface, isInteractive: true })
    at.prompts = 5
    await $.turn.complete(ended(1))
    await clock.advance(100)
    expect(asked).toHaveLength(0)
    expect(renamed).toEqual(['🌵 My own name'])
    expect(colored).toEqual([])
  })

  // A command run in the app lands in the conversation as the person's message
  // and closes a question the turn left open, so there the app's tool alone titles it.
  test(`in the desktop app, naming posts no /rename or /color, only the app's title (${surface})`, NAMING, async ($, on) => {
    const { renamed, colored, inApp, clock, at } = fake(on)
    at.app = true
    await $.session.start({ cwd: '/tmp', surface, isInteractive: true })
    await $.turn.complete(ended(1))
    await clock.advance(100)
    expect(inApp).toEqual(['🐳 Myna mod: session names'])
    expect(renamed).toEqual([])
    expect(colored).toEqual([])
  })

  test(`in the desktop app, a name typed by hand gets the icon in the app's title, and no /color (${surface})`, NAMING, async ($, on) => {
    const { renamed, colored, inApp, clock, at } = fake(on)
    at.app = true
    await $.session.start({ cwd: '/tmp', surface, isInteractive: true })
    await $.turn.complete(ended(1))
    await clock.advance(100)
    const by = { origin: { kind: 'composer' as const }, presentation: { isFullscreen: false, columns: 120 } }
    await $.command.run({ command: 'rename', args: 'My own name', ...by })
    await clock.advance(100)
    // Only the person's own /rename ran, with the icon put in front.
    expect(renamed).toEqual(['🐳 My own name'])
    expect(inApp).toEqual(['🐳 Myna mod: session names', '🐳 My own name'])
    expect(colored).toEqual([])
  })

  test(`in the desktop app, a /color typed by hand moves the icon in the app's title, with no /rename (${surface})`, NAMING, async ($, on) => {
    const { renamed, colored, inApp, clock, at } = fake(on)
    at.app = true
    await $.session.start({ cwd: '/tmp', surface, isInteractive: true })
    await $.turn.complete(ended(1))
    await clock.advance(100)
    const by = { origin: { kind: 'composer' as const }, presentation: { isFullscreen: false, columns: 120 } }
    await $.command.run({ command: 'color', args: 'red', ...by })
    await clock.advance(100)
    expect(colored).toEqual(['red'])
    expect(renamed).toEqual([])
    expect(inApp).toEqual(['🐳 Myna mod: session names', '🍎 Myna mod: session names'])
  })

  test(`in a terminal, without the app's tools, naming runs /color and /rename (${surface})`, NAMING, async ($, on) => {
    const { renamed, colored, inApp, clock } = fake(on)
    await $.session.start({ cwd: '/tmp', surface, isInteractive: true })
    await $.turn.complete(ended(1))
    await clock.advance(100)
    expect(renamed).toEqual(['🐳 Myna mod: session names'])
    expect(colored).toEqual(['blue'])
    expect(inApp).toEqual([])
  })

  test(`each colour hands out its icons in turn (${surface})`, NAMING, async ($, on) => {
    const { renamed, clock } = fake(on, { iconTurns: { blue: 3 } })
    await $.session.start({ cwd: '/tmp', surface, isInteractive: true })
    await $.turn.complete(ended(1))
    await clock.advance(100)
    expect(renamed).toEqual(['🦋 Myna mod: session names'])
  })

  test(`a /color typed by hand moves Myna's icon to one of that colour (${surface})`, NAMING, async ($, on) => {
    const { renamed, colored, clock } = fake(on)
    await $.session.start({ cwd: '/tmp', surface, isInteractive: true })
    await $.turn.complete(ended(1))
    await clock.advance(100)
    const by = { origin: { kind: 'composer' as const }, presentation: { isFullscreen: false, columns: 120 } }
    await $.command.run({ command: 'color', args: 'red', ...by })
    await clock.advance(100)
    expect(colored).toEqual(['blue', 'red'])
    expect(renamed).toEqual(['🐳 Myna mod: session names', '🍎 Myna mod: session names'])
  })

  test(`an icon typed in front of a name stays, whatever the colour (${surface})`, NAMING, async ($, on) => {
    const { renamed, colored, clock } = fake(on)
    await $.session.start({ cwd: '/tmp', surface, isInteractive: true })
    const by = { origin: { kind: 'composer' as const }, presentation: { isFullscreen: false, columns: 120 } }
    await $.command.run({ command: 'rename', args: '🚀 Launch prep', ...by })
    await clock.advance(100)
    await $.command.run({ command: 'color', args: 'red', ...by })
    await clock.advance(100)
    expect(renamed).toEqual(['🚀 Launch prep'])
    expect(colored).toEqual(['blue', 'red'])
  })

  test(`a name the person types stops Myna renaming, and still gets a colour and an icon (${surface})`, NAMING, async ($, on) => {
    const { asked, renamed, colored, clock } = fake(on)
    await $.session.start({ cwd: '/tmp', surface, isInteractive: true })
    await $.command.run({
      command: 'rename',
      args: 'My own name',
      origin: { kind: 'composer' },
      presentation: { isFullscreen: false, columns: 120 },
    })
    await $.turn.complete(ended(1))
    await clock.advance(100)
    expect(asked).toHaveLength(0)
    expect(renamed).toEqual(['🐳 My own name'])
    expect(colored).toEqual(['blue'])
  })

  test(`colours go round in turn across sessions, and only the first rename sets one (${surface})`, NAMING, async ($, on) => {
    const { colored, clock } = fake(on, { nextColor: 7 })
    await $.session.start({ cwd: '/tmp', surface, isInteractive: true })
    const by = { origin: { kind: 'composer' as const }, presentation: { isFullscreen: false, columns: 120 } }
    await $.command.run({ command: 'rename', args: 'First', ...by })
    await clock.advance(100)
    await $.command.run({ command: 'rename', args: 'Second', ...by })
    await clock.advance(100)
    // The eighth colour, then the count wraps for the next session.
    expect(colored).toEqual(['red'])
  })

  test(`a /color the person typed is never overridden, and picks the icon (${surface})`, NAMING, async ($, on) => {
    const { renamed, colored, clock } = fake(on)
    await $.session.start({ cwd: '/tmp', surface, isInteractive: true })
    const by = { origin: { kind: 'composer' as const }, presentation: { isFullscreen: false, columns: 120 } }
    await $.command.run({ command: 'color', args: 'pink', ...by })
    await $.command.run({ command: 'rename', args: 'Mine', ...by })
    await clock.advance(100)
    expect(colored).toEqual(['pink'])
    expect(renamed).toEqual(['🌸 Mine'])
  })

  test(`/myna title names the session now, after the command returns (${surface})`, NAMING, async ($, on) => {
    const { renamed, colored, clock } = fake(on)
    on('ui.toast', async (_$, e, next) => next(e))
    await $.session.start({ cwd: '/tmp', surface, isInteractive: true })
    const by = { origin: { kind: 'composer' as const }, presentation: { isFullscreen: false, columns: 120 } }
    expect(await $.command.run({ command: 'myna', args: 'title', ...by })).toEqual({ text: 'Myna: naming this session…' })
    await clock.advance(100)
    expect(renamed).toEqual(['🐳 Myna mod: session names'])
    expect(colored).toEqual(['blue'])
  })

  test(`with naming off, the default, turns rename nothing and colour nothing (${surface})`, async ($, on) => {
    const { asked, renamed, colored, clock, at } = fake(on)
    await $.session.start({ cwd: '/tmp', surface, isInteractive: true })
    for (let n = 1; n <= 11; n++) {
      at.prompts = n
      await $.turn.complete(ended(n))
      await clock.advance(100)
    }
    const by = { origin: { kind: 'composer' as const }, presentation: { isFullscreen: false, columns: 120 } }
    await $.command.run({ command: 'rename', args: 'Mine', ...by })
    await clock.advance(100)
    expect(asked).toHaveLength(0)
    expect(renamed).toEqual(['Mine'])
    expect(colored).toEqual([])
  })

  test(`with naming off, /myna title still names the session, without a colour or icon (${surface})`, async ($, on) => {
    const { renamed, colored, clock } = fake(on)
    on('ui.toast', async (_$, e, next) => next(e))
    await $.session.start({ cwd: '/tmp', surface, isInteractive: true })
    const by = { origin: { kind: 'composer' as const }, presentation: { isFullscreen: false, columns: 120 } }
    await $.command.run({ command: 'myna', args: 'title', ...by })
    await clock.advance(100)
    expect(renamed).toEqual(['Myna mod: session names'])
    expect(colored).toEqual([])
  })
}
