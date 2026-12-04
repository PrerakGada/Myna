// myna-play — read any Claude reply aloud on Myna.
//
// Under each reply block worth hearing, one row led by "Myna controls": Play (now,
// interrupting), Bold (only its bold claims), Queue (after what's playing),
// Summary (one Claude call shortens this reply, then reads it), Chat (one
// Claude call summarises the whole conversation, then reads it),
// Pause/Resume, Stop (also clears the queue). Summary, Bold and Chat also show,
// under the row, the exact text Myna was given, so a missed word can be read.
// While Myna reads, the word being spoken is lit: in that box for Summary,
// Bold and Chat, and in a one-line strip under the row for Play and Queue.
// From the keyboard:
// /myna, /myna bold, /myna summary, /myna chat, /myna queue, /myna pause, /myna stop.
//
// Which word: the daemon's GET /reading/events feed (Server-Sent Events),
// followed for the session's life through one `curl -N`.
//
// Plays on the Myna daemon's own player (POST /speak). That is not the Mac
// app's player, so Myna's hotkeys don't control these reads (the pill does
// show them, with live captions, through the same /reading/events feed); the
// queue is kept here, per session, and drained when the daemon goes idle.
//
// Three choices are the person's (plugin.json `userConfig`, in /config or
// Myna's Dashboard → Reading → Claude Code controls): the model Summary and
// Chat call (Haiku 5.5 unless Sonnet 5.5 is picked), whether sessions get
// named and coloured (off unless turned on), and whether each summary shows
// its cost (hidden unless asked for, in dollars or dollars and rupees).
import { atom, read, update } from 'claude-code'
import type { EngineInterface as Engine, Register } from 'claude-code'

import type { Cost, Finals, ModelId, Now, Options, Price, Queued, Range, Shown, ShownKind, Spend, SpendBy, SpendKind } from '../types'
import {
  ALL_ICONS,
  cleanName,
  COLORS,
  iconsFor,
  leadingIcon,
  NAME_PROMPT,
  namingText,
  oneLiners,
  promptText,
  RENAME_EVERY,
  titled,
} from './naming'
import type { Naming } from '../types'

const DAEMON = 'http://127.0.0.1:8766'
// Narration lines ("Checking the plan dialog.") don't earn a button row.
const MIN_CHARS = 160

const lastAnswer = atom({ plugin: 'myna-play', key: 'lastAnswer' } as const, null)
const queue = atom({ plugin: 'myna-play', key: 'queue' } as const, [] as Queued)
// What Summary/Bold/Chat last read for each reply block, keyed by replyKey().
const shown = atom({ plugin: 'myna-play', key: 'shown' } as const, {} as Shown)
// Older panels drop off past this many replies.
const SHOWN_MAX = 40
// The word being read, per reply block, is the `reading` family's member
// for its replyKey() (so only that block redraws per word); this says
// which block holds it.
const readingOwner = atom({ plugin: 'myna-play', key: 'readingOwner' } as const, null as string | null)
// Replies that ended a turn. The narration between tool calls never gets
// controls; the Heron mod folds it away. Same keys and rule as Heron's rules.ts.
const finals = atom({ plugin: 'myna-play', key: 'finals' } as const, {} as Finals)
const FINALS_MAX = 4000
const RECAP = '**In one line:**'

export function finalKeys(text: string): string[] {
  const t = text.replace(/\s+/g, ' ').trim()
  if (!t) return []
  return ['h' + replyKey(t.slice(0, 160)), 't' + replyKey(t.slice(-160))]
}

export function isAnswer(text: string, known: Finals): boolean {
  return text.includes(RECAP) || finalKeys(text).some(k => known[k])
}

async function markAnswer($: Engine, text: string): Promise<void> {
  // Heron may draw the reply with its recap split off; keep that form's keys too.
  const at = text.lastIndexOf(RECAP)
  const keys = [...new Set([...finalKeys(text), ...(at >= 0 ? finalKeys(text.slice(0, at)) : [])])]
  if (!keys.length) return
  const kept = ((await $.store.get('finals')) as string[] | undefined) ?? []
  await $.store.set('finals', [...kept.filter(k => !keys.includes(k)), ...keys].slice(-FINALS_MAX))
  await update($, finals, f => {
    const out: Finals = { ...f }
    for (const k of keys) out[k] = true
    return out
  })
}

// FNV-1a over the reply text: a short, stable key for a reply block.
export function replyKey(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(36)
}

async function show(
  $: Engine,
  reply: string,
  kind: ShownKind,
  status: 'working' | 'ready' | 'failed',
  text = '',
  cost?: Cost,
): Promise<void> {
  const key = replyKey(reply)
  await update($, shown, all => {
    const rest = Object.entries(all).filter(([k]) => k !== key).slice(-(SHOWN_MAX - 1))
    return { ...Object.fromEntries(rest), [key]: { kind, status, text, ...(cost ? { cost } : {}) } }
  })
}

async function hide($: Engine, reply: string): Promise<string> {
  const key = replyKey(reply)
  await update($, shown, all => Object.fromEntries(Object.entries(all).filter(([k]) => k !== key)))
  return 'Myna: transcript hidden'
}

// Port of Myna's BoldClaims.swift (apps/macos/Sources/MenuBar/BoldClaims.swift),
// so "Bold" reads exactly what Myna's "Read only the bold claims" setting would.
export function boldClaims(markdown: string): string | null {
  const prose = markdown
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
  const claims: string[] = []
  for (const match of prose.matchAll(/\*\*(?=\S)([^\n]+?)(?<=\S)\*\*/g)) {
    const claim = cleanClaim(match[1] ?? "")
    if (claim && claims[claims.length - 1] !== claim) claims.push(claim)
  }
  return claims.length ? claims.join(' ') : null
}

function cleanClaim(raw: string): string | null {
  let text = raw
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_]/g, '')
    .trim()
  if (!/\p{L}/u.test(text)) return null
  // "**Why:**" / "**Next step:**" label a paragraph; alone they're noise.
  if (text.endsWith(':')) {
    if (text.split(/\s+/).length <= 4) return null
    text = text.slice(0, -1)
  }
  if (!/[.!?]$/.test(text)) text += '.'
  return text
}

const DOWN = "Myna isn't running (open Myna, or run `myna doctor`)"

async function call($: Engine, path: string, payload?: object): Promise<{ ok: boolean; body: Record<string, unknown> }> {
  const res = await $.http.fetch(`${DAEMON}${path}`, {
    method: payload || path !== '/status' ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json' },
    ...(payload ? { body: JSON.stringify(payload) } : {}),
  })
  let body: Record<string, unknown> = {}
  try {
    body = JSON.parse(res.text || '{}') as Record<string, unknown>
  } catch {}
  return { ok: res.ok && body.ok !== false, body }
}

async function playerState($: Engine): Promise<string> {
  const { body } = await call($, '/status')
  return typeof body.state === 'string' ? body.state : 'idle'
}

export async function speak($: Engine, text: string): Promise<string> {
  try {
    const { ok, body } = await call($, '/speak', { text, source: 'claude_code' })
    return ok ? 'Myna is reading' : `Myna: ${String(body.reason ?? 'nothing to read')}`
  } catch {
    return DOWN
  }
}

async function enqueue($: Engine, text: string): Promise<string> {
  try {
    const [state, waiting] = await Promise.all([playerState($), read($, queue)])
    if (state === 'idle' && waiting.length === 0) return speak($, text)
    await update($, queue, q => [...q, text])
    return `Queued for Myna (${waiting.length + 1} waiting)`
  } catch {
    return DOWN
  }
}

// Plays the next queued read once the daemon has gone idle.
async function drain($: Engine): Promise<void> {
  const waiting = await read($, queue)
  const next = waiting[0]
  if (next === undefined) return
  try {
    if ((await playerState($)) !== 'idle') return
  } catch {
    return
  }
  await update($, queue, q => q.slice(1))
  await speak($, next)
}

async function togglePause($: Engine): Promise<string> {
  try {
    const state = await playerState($)
    if (state === 'paused') return (await call($, '/resume')).ok ? 'Myna resumed' : DOWN
    if (state === 'playing') {
      // The daemon ignores a pause while it is still making the first audio.
      if (!(await call($, '/pause')).ok) return DOWN
      return (await playerState($)) === 'paused'
        ? 'Myna paused'
        : 'Myna is still preparing the audio; press Pause again in a moment'
    }
    return 'Myna is not reading anything'
  } catch {
    return DOWN
  }
}

async function stop($: Engine): Promise<string> {
  await update($, queue, () => [])
  try {
    await call($, '/stop')
    return 'Myna stopped, queue cleared'
  } catch {
    return DOWN
  }
}

// ---- the word being read -------------------------------------------------

type Feed = {
  id?: string
  text?: string | null
  spoken?: string
  state?: string
  reason?: string
  src?: Range | null
  at?: Range | null
  word?: Feed | null
  reading?: Feed | null
}

// One Server-Sent Events frame: its event name and its JSON data.
export function parseFrame(frame: string): { event: string; data: Feed } | null {
  let event = 'message'
  const data: string[] = []
  for (const line of frame.split('\n')) {
    if (line.startsWith('event:')) event = line.slice(6).trim()
    else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
  }
  if (!data.length) return null
  try {
    return { event, data: JSON.parse(data.join('\n')) as Feed }
  } catch {
    return null
  }
}

// The sentence of `spoken` holding the word at `at`, cut to about `reach`
// characters either side, with the word's range in what comes back.
export function sentenceAround(spoken: string, at: Range, reach = 140): { text: string; range: Range } {
  const [a, b] = at
  let start = 0
  let end = spoken.length
  for (const m of spoken.matchAll(/[.!?…]+["')\]]*\s+|\n+/g)) {
    const i = m.index ?? 0
    if (i + m[0].length <= a) start = i + m[0].length
    else if (i >= b) {
      end = i + m[0].trimEnd().length
      break
    }
  }
  let pre = ''
  let post = ''
  if (a - start > reach) {
    const space = spoken.indexOf(' ', a - reach)
    start = space >= 0 && space < a ? space + 1 : a - reach
    pre = '…'
  }
  if (end - b > reach) {
    const space = spoken.lastIndexOf(' ', b + reach)
    end = space > b ? space : b + reach
    post = '…'
  }
  const shift = pre.length - start
  return { text: pre + spoken.slice(start, end) + post, range: [a + shift, b + shift] }
}

// Which reply block a read belongs to, from the text the mod sent: a
// transcript box showing exactly that text, or else the reply itself.
async function ownerOf($: Engine, text: string | null | undefined): Promise<{ key: string; kind: Now['kind'] } | null> {
  if (!text) return null
  for (const [key, panel] of Object.entries(await read($, shown))) {
    if (panel.status === 'ready' && panel.text === text) return { key, kind: 'panel' }
  }
  return { key: replyKey(text), kind: 'reply' }
}

async function setNow($: Engine, key: string, change: (now: Now | null) => Now | null): Promise<void> {
  await update($, { plugin: 'myna-play', key: 'reading', id: key } as const, n => change(n ?? null))
}

async function clearNow($: Engine): Promise<void> {
  const key = await read($, readingOwner)
  if (key) await setNow($, key, () => null)
  await update($, readingOwner, () => null)
}

async function begin($: Engine, r: Feed): Promise<void> {
  await clearNow($)
  const owner = await ownerOf($, r.text)
  if (!owner || !r.id) return
  const state = r.state === 'playing' || r.state === 'paused' ? r.state : 'preparing'
  const word = r.word ?? null
  const id = r.id
  await update($, readingOwner, () => owner.key)
  await setNow($, owner.key, () => ({
    id,
    kind: owner.kind,
    state,
    src: word?.src ?? null,
    at: word?.at ?? null,
    spoken: r.spoken ?? '',
  }))
}

async function onFeed($: Engine, event: string, d: Feed): Promise<void> {
  if (event === 'snapshot') {
    const r = d.reading
    if (r && r.state !== 'ended') await begin($, r)
    else await clearNow($)
    return
  }
  if (event === 'start') return begin($, d)
  const key = await read($, readingOwner)
  if (!key) return
  const change = (patch: Partial<Now>) => (n: Now | null) => (n && n.id === d.id ? { ...n, ...patch } : n)
  if (event === 'word') await setNow($, key, change({ state: 'playing', src: d.src ?? null, at: d.at ?? null }))
  else if (event === 'pause') await setNow($, key, change({ state: 'paused' }))
  else if (event === 'resume') await setNow($, key, change({ state: 'playing' }))
  else if (event === 'end' && (await read($, { plugin: 'myna-play', key: 'reading', id: key } as const))?.id === d.id) await clearNow($)
}

// Follows the feed for the session's life; when Myna is down or restarts,
// clears any lit word and tries again, backing off to half a minute.
let following = false
let retryMs = 2000

async function follow($: Engine): Promise<void> {
  if (following) return
  following = true
  try {
    const feed = $.process.spawn({
      argv: ['curl', '-sN', '--no-buffer', '-H', 'Accept: text/event-stream', `${DAEMON}/reading/events`],
    })
    let buffer = ''
    for await (const piece of feed) {
      if (piece.stream !== 'stdout') continue
      buffer += piece.text
      for (let cut = buffer.indexOf('\n\n'); cut >= 0; cut = buffer.indexOf('\n\n')) {
        const frame = parseFrame(buffer.slice(0, cut))
        buffer = buffer.slice(cut + 2)
        if (!frame) continue
        retryMs = 2000
        await onFeed($, frame.event, frame.data)
      }
    }
  } catch {
    // curl missing or refused: same as Myna being down.
  } finally {
    following = false
  }
  try {
    await clearNow($)
  } catch {}
  $.clock.after(retryMs, () => void follow($))
  retryMs = Math.min(retryMs * 2, 30_000)
}

// Summaries are mechanical work: the model the person picked (userConfig
// `model`), never the session's. One call per press, no tools, no agent.
// Full ids, not aliases, so the price below stays the price of the model
// actually called.
//
// Claude API list prices, USD per million tokens (cache write = 5-minute
// TTL, 1.25x input; Haiku's up to 100K-token prompts). On a Max/Pro login
// these calls draw on the plan's limits instead of being billed, so this is
// the API-rate equivalent: what the same calls would cost on an API key.
export const MODELS: Record<ModelId, { name: string; price: Price }> = {
  'claude-haiku-5-5': { name: 'Haiku 5.5', price: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 } },
  'claude-sonnet-5-5': { name: 'Sonnet 5.5', price: { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 } },
}

// The person's choices (plugin.json `userConfig`), set by register(); the
// defaults are what someone who never opened /config or Myna's settings gets.
export const DEFAULTS: Options = { model: 'claude-haiku-5-5', nameSessions: false, costLine: 'off' }
let options: Options = DEFAULTS

export function readOptions(raw: Readonly<Record<string, unknown>> | undefined): Options {
  const model = raw?.model
  const costLine = raw?.costLine
  return {
    model: typeof model === 'string' && model in MODELS ? (model as ModelId) : DEFAULTS.model,
    nameSessions: raw?.nameSessions === true || raw?.nameSessions === 'true',
    costLine: costLine === 'usd' || costLine === 'usd+inr' ? costLine : DEFAULTS.costLine,
  }
}

type Usage = { input_tokens: number; output_tokens: number; cache_read_input_tokens: number; cache_creation_input_tokens: number }

export function costOf(u: Usage, model: ModelId = options.model): Cost {
  const price = MODELS[model].price
  const c = {
    input: u.input_tokens,
    output: u.output_tokens,
    cacheRead: u.cache_read_input_tokens,
    cacheWrite: u.cache_creation_input_tokens,
  }
  const usd =
    (c.input * price.input + c.output * price.output + c.cacheRead * price.cacheRead + c.cacheWrite * price.cacheWrite) /
    1_000_000
  return { ...c, usd }
}

// For reading costs in rupees; a rough fixed rate, not a live one.
const INR_PER_USD = 95

export function inr(n: number): string {
  return `₹${(n * INR_PER_USD).toFixed(2)}`
}

export function usd(n: number): string {
  return n === 0 ? '$0' : n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(3)}`
}

const tokens = (n: number) => n.toLocaleString('en-US')

const NO_SPEND: Spend = { calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, usd: 0 }

function addSpend(a: Spend, c: Cost): Spend {
  return {
    ...a,
    calls: a.calls + 1,
    input: a.input + c.input,
    output: a.output + c.output,
    cacheRead: a.cacheRead + c.cacheRead,
    cacheWrite: a.cacheWrite + c.cacheWrite,
    usd: a.usd + c.usd,
  }
}

function sumSpend(a: Spend, b: Spend): Spend {
  return {
    calls: a.calls + b.calls,
    input: a.input + b.input,
    output: a.output + b.output,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: a.cacheWrite + b.cacheWrite,
    usd: a.usd + b.usd,
  }
}

// What Myna's Claude calls cost, by kind: this session's in `spend`, every
// session's in the mod's store (summaries keep the key they started with).
const SPEND: Record<SpendKind, { title: string; storeKey: string }> = {
  summaries: { title: 'Summaries (Summary, Chat)', storeKey: 'summarySpend' },
  names: { title: 'Session names', storeKey: 'nameSpend' },
}
const sessionSpend = atom({ plugin: 'myna-play', key: 'spend' } as const, {} as SpendBy)

async function totalSpend($: Engine, kind: SpendKind): Promise<Spend> {
  const v = (await $.store.get(SPEND[kind].storeKey)) as Spend | undefined
  return v && typeof v.usd === 'number' ? v : NO_SPEND
}

export async function recordSpend($: Engine, kind: SpendKind, c: Cost): Promise<void> {
  await update($, sessionSpend, s => ({ ...s, [kind]: addSpend(s[kind] ?? NO_SPEND, c) }))
  const all = await totalSpend($, kind)
  await $.store.set(SPEND[kind].storeKey, {
    ...addSpend(all, c),
    since: all.since ?? new Date(await $.clock.now()).toISOString().slice(0, 10),
  })
}

async function spendReport($: Engine): Promise<string> {
  const kinds = Object.keys(SPEND) as SpendKind[]
  const session = await read($, sessionSpend)
  const totals = await Promise.all(kinds.map(k => totalSpend($, k)))
  const calls = (s: Spend) => `${s.calls} ${s.calls === 1 ? 'call' : 'calls'}`
  const rupees = options.costLine === 'usd+inr'
  const price = (s: Spend) => (rupees ? `≈ ${usd(s.usd)} (${inr(s.usd)})` : `≈ ${usd(s.usd)}`)
  const { name, price: rate } = MODELS[options.model]
  const block = (title: string, each: Spend[]) => {
    const all = each.reduce(sumSpend, NO_SPEND)
    return [
      `${title}: ${price(all)} over ${calls(all)}`,
      ...kinds.map(
        (k, i) =>
          `  ${SPEND[k].title}: ${calls(each[i]!)} · ↑${tokens(each[i]!.input + each[i]!.cacheRead + each[i]!.cacheWrite)} / ↓${tokens(each[i]!.output)} · ${price(each[i]!)}`,
      ),
    ].join('\n')
  }
  const since = totals.map(t => t.since).filter(Boolean).sort()[0]
  return [
    `Myna's Claude calls (now ${name}, at Claude API rates: $${rate.input}/M in, $${rate.output}/M out${rupees ? `; ₹${INR_PER_USD} to the dollar` : ''})`,
    block('This session', kinds.map(k => session[k] ?? NO_SPEND)),
    block(`All time${since ? ` (since ${since})` : ''}`, totals),
    'On a Max or Pro login these calls use plan limits rather than being billed; the dollars are the API-rate equivalent.',
  ].join('\n')
}

// ---- session names (the plain-text half: naming.tsx) ----------------------

// Each session's naming sits in the store under its id, not in memory, so a
// session resumed, reloaded or reopened keeps its name, colour and icon. The
// oldest drop off past this many sessions.
const NAMED_MAX = 500
// A session with this many prompts and no record was open before Myna kept
// one: it already has a colour, and keeps it.
const UNRECORDED_AT = 3
// What a session that came with a colour of its own records as its colour.
const ITS_OWN = 'its own'

async function namingKey($: Engine): Promise<string> {
  return `name:${await $.session.id()}`
}

async function readNaming($: Engine): Promise<Naming | undefined> {
  return (await $.store.get(await namingKey($))) as Naming | undefined
}

async function setNaming($: Engine, change: (n: Naming) => Naming): Promise<Naming> {
  const key = await namingKey($)
  const had = (await $.store.get(key)) as Naming | undefined
  const n = change(had ?? { name: null, manual: false, namedAt: null })
  await $.store.set(key, n)
  if (!had) {
    const named = (await $.store.keys()).filter(k => k.startsWith('name:'))
    for (const old of named.slice(0, -NAMED_MAX)) await $.store.delete(old)
  }
  return n
}

async function ask($: Engine, prompt: string, maxTokens: number): Promise<{ text: string | null; cost: Cost }> {
  const r = await $.model.complete({ model: options.model, effort: 'low', maxTokens, timeoutMs: 60_000, prompt })
  return { text: r.isAnswered && r.text.trim() ? r.text.trim() : null, cost: costOf(r.usage) }
}

// The session's record. A session open before Myna kept one is recorded now
// as coloured, so it keeps the colour it came with.
async function namingNow($: Engine): Promise<Naming | undefined> {
  const n = await readNaming($)
  if (n) return n
  const prompts = await $.session.turns()
  if (prompts < UNRECORDED_AT) return undefined
  return setNaming($, s => ({ ...s, namedAt: prompts, color: ITS_OWN }))
}

// Names the session after its first reply, then looks again every
// RENAME_EVERY prompts the person sends. A session without its icon yet gets
// one at its next reply: a name the person typed keeps its words, with no
// model call.
async function nameIfDue($: Engine): Promise<void> {
  const n = await namingNow($)
  if (n?.manual) {
    if (n.name && !n.icon) await retitle($, n.name)
    return
  }
  if (n?.namedAt == null || !n.icon || (await $.session.turns()) - n.namedAt >= RENAME_EVERY) await nameSession($)
}

// The session's colour and icon, each picked once and recorded: the colour in
// turn across sessions, the icon in turn among that colour's. It runs no
// command, so a command hook can call it; `newColor` is the colour to /color
// when it was picked just now.
async function pickLook($: Engine): Promise<{ icon: string; newColor: string | null }> {
  const n = await readNaming($)
  let color = n?.color
  let newColor: string | null = null
  if (!color) {
    const i = Number((await $.store.get('nextColor')) ?? 0) % COLORS.length
    color = newColor = COLORS[i]!
    await $.store.set('nextColor', (i + 1) % COLORS.length)
  }
  const icon = n?.icon ?? (await nextIcon($, color))
  await setNaming($, s => ({ ...s, color, icon }))
  return { icon, newColor }
}

// The next icon in turn for a colour; each colour keeps its own turn.
async function nextIcon($: Engine, color: string): Promise<string> {
  const icons = iconsFor(color)
  const turn = icons === ALL_ICONS ? 'any' : color
  const turns = ((await $.store.get('iconTurns')) as Record<string, number> | undefined) ?? {}
  const i = (turns[turn] ?? 0) % icons.length
  await $.store.set('iconTurns', { ...turns, [turn]: (i + 1) % icons.length })
  return icons[i]!
}

// Titles the session with its icon in front of `name` (naming on), and gives
// it its colour when that is new.
async function retitle($: Engine, name: string): Promise<string> {
  let title = name
  let color: string | null = null
  if (options.nameSessions) {
    const look = await pickLook($)
    color = look.newColor
    title = titled(look.icon, name)
  }
  await setTitle($, title, color)
  return title
}

// In the Claude desktop app the app's session tools set the title and post
// nothing. A /rename or /color run there lands in the conversation as the
// person's own message, which closes any question the last turn left open
// (the wrap-up box and its buttons), and the app shows no colour anyway.
// Elsewhere: /color when `color` is new, then /rename, which also retitles
// the terminal tab.
async function setTitle($: Engine, title: string, color: string | null): Promise<void> {
  if (await titleInApp($, title)) return
  if (color) await $.command.run({ command: 'color', args: color })
  await $.command.run({ command: 'rename', args: title })
}

// The Claude desktop app keeps a session title of its own, which /rename
// doesn't reach; the app's session tools set it. True when they answered:
// outside the app there is no such server, and the call is refused.
const APP_SESSIONS = 'ccd_session_mgmt'

async function titleInApp($: Engine, title: string): Promise<boolean> {
  return $.mcp.call(APP_SESSIONS, 'set_session_title', { session_id: 'self', title }).then(
    () => true,
    () => false,
  )
}

// Names the session from every prompt so far and Claude's one-line recaps.
async function nameSession($: Engine): Promise<string> {
  const messages = await $.session.messages()
  const prompts = messages.map(promptText).filter((t): t is string => t !== null)
  if (!prompts.length) return 'Myna: nothing in this session to name it by yet'
  const current = (await readNaming($))?.name ?? null
  const material = namingText(current, prompts, oneLiners(messages))
  const got = await ask($, `${NAME_PROMPT}\n\n<session>\n${material}\n</session>`, 40)
  await recordSpend($, 'names', got.cost)
  const name = cleanName(got.text)
  const at = await $.session.turns()
  const was = await setNaming($, s => ({ ...s, namedAt: at }))
  if (!name) return 'Myna: Claude gave no name; try again'
  // With naming on, a session still without its icon is retitled even when the name fits.
  if (name === current && (was.icon || !options.nameSessions)) return `Myna: the name still fits (${name})`
  const title = await retitle($, name)
  await setNaming($, s => ({ ...s, name }))
  return `Myna named this session: ${title}`
}

const REPLY_PROMPT = `Turn a coding assistant's reply into a short summary to be read aloud to the person it was written for.
Plain spoken sentences only: no markdown, lists, headings, code, file paths or URLs (name a file in words if it matters).
Keep only what was found, what was done or decided, and anything the listener has to do; drop explanation and caveats.
Aim for a quarter of the original length, never more than four sentences.
Output only the summary.`

const CHAT_PROMPT = `Summarise a conversation between a person and a coding assistant, to be read aloud to that person.
Plain spoken sentences only: no markdown, lists, code, file paths or URLs.
Cover what they asked for, what was done, what was decided, and what is still open or waiting on them.
Under 150 words. Output only the summary.`

// The last ~100k tokens of a conversation is plenty to summarise.
const CHAT_CHARS = 400_000

// Pressing Summary twice on the same reply costs one call, not two.
// Module-level on purpose: a reload just means one fresh call.
const summaries = new Map<string, { text: string; cost: Cost }>()

type Summary = { text: string | null; cost: Cost }

// Every call's usage is recorded, a failed one's too; a cached answer
// comes back with its original cost marked `reused` and records nothing.
async function summarise($: Engine, instructions: string, material: string): Promise<Summary> {
  const cached = summaries.get(material)
  if (cached) return { text: cached.text, cost: { ...cached.cost, reused: true } }
  const r = await $.model.complete({
    model: options.model,
    effort: 'low',
    maxTokens: 600,
    timeoutMs: 60_000,
    prompt: `${instructions}\n\n<text>\n${material}\n</text>`,
  })
  const cost = costOf(r.usage)
  await recordSpend($, 'summaries', cost)
  if (!r.isAnswered || !r.text.trim()) return { text: null, cost }
  summaries.set(material, { text: r.text.trim(), cost })
  return { text: r.text.trim(), cost }
}

const NO_SUMMARY = 'Myna: Claude gave no summary; try again'

// `panel` is the reply block whose transcript box shows the summary; the
// /myna command has none and prints the summary in its own output instead.
async function speakSummary($: Engine, text: string, panel?: string): Promise<string> {
  $.ui.toast('Myna: summarising this reply with Claude…')
  if (panel) await show($, panel, 'summary', 'working')
  const { text: summary, cost } = await summarise($, REPLY_PROMPT, text)
  if (panel) await show($, panel, 'summary', summary ? 'ready' : 'failed', summary ?? NO_SUMMARY, cost)
  return summary ? speak($, summary) : NO_SUMMARY
}

// The main conversation as plain text: who said what, tool runs as one line.
export function chatText(messages: readonly { role: string; text: string; toolUses: readonly { tool: string }[] }[]): string {
  const lines: string[] = []
  for (const m of messages) {
    if (m.text.trim()) lines.push(`${m.role === 'user' ? 'Person' : 'Assistant'}: ${m.text.trim()}`)
    if (m.toolUses.length) lines.push(`[Assistant used: ${m.toolUses.map(t => t.tool).join(', ')}]`)
  }
  const all = lines.join('\n\n')
  return all.length > CHAT_CHARS ? all.slice(-CHAT_CHARS) : all
}

async function speakChat($: Engine, panel?: string): Promise<string> {
  const material = chatText(await $.session.messages())
  if (!material.trim()) return 'Myna: nothing in this conversation to summarise yet'
  $.ui.toast('Myna: summarising the whole conversation with Claude…')
  if (panel) await show($, panel, 'chat', 'working')
  const { text: summary, cost } = await summarise($, CHAT_PROMPT, material)
  if (panel) await show($, panel, 'chat', summary ? 'ready' : 'failed', summary ?? NO_SUMMARY, cost)
  return summary ? speak($, summary) : NO_SUMMARY
}

async function speakClaims($: Engine, reply: string, claims: string): Promise<string> {
  await show($, reply, 'bold', 'ready', claims)
  return speak($, claims)
}

// One summary's cost, for the box's header: ↑ tokens sent, ↓ tokens back,
// then the price at API rates in dollars and rupees.
// Empty when the person keeps costs hidden (userConfig `costLine`, off by default).
export function costLine(c: Cost, shown: Options['costLine'] = options.costLine): string {
  if (shown === 'off') return ''
  const price = shown === 'usd+inr' ? `≈ ${usd(c.usd)} · ${inr(c.usd)}` : `≈ ${usd(c.usd)}`
  const line = `↑${tokens(c.input + c.cacheRead + c.cacheWrite)} / ↓${tokens(c.output)} · ${price}`
  return c.reused ? `${line} · reused` : line
}

// The /myna command's reply: the status line, then what was read and its cost.
function withTranscript(status: string, got: Summary | string): string {
  const text = typeof got === 'string' ? got : got.text
  if (!text || status !== 'Myna is reading') return status
  const cost = typeof got === 'string' ? '' : costLine(got.cost)
  return cost ? `${status}:\n\n${text}\n\n${cost}` : `${status}:\n\n${text}`
}

// Icon-only controls. Emoji carry their own colour (a Button's label takes
// none at rest); hovering tints the cell and shows the name above the icon,
// in the blank line the row keeps over itself.
// The transcript box under the row, per kind.
const PANEL: Record<ShownKind, { title: string; working: string }> = {
  summary: { title: 'Summary · what Myna read', working: 'Summarising this reply with Claude…' },
  bold: { title: 'Bold claims · what Myna read', working: '' },
  chat: { title: 'Chat summary · what Myna read', working: 'Summarising the whole conversation with Claude…' },
}

const ICONS = {
  play: { icon: '🔊', name: 'Play', color: 'green' },
  bold: { icon: '🅱️', name: 'Bold claims', color: '#e05252' },
  summary: { icon: '📝', name: 'Summary', color: '#b07cd8' },
  chat: { icon: '💬', name: 'Chat summary', color: '#e08a3c' },
  queue: { icon: '➕', name: 'Queue', color: 'cyan' },
  pause: { icon: '⏸️', name: 'Pause / resume', color: 'blue' },
  stop: { icon: '⏹️', name: 'Stop', color: 'red' },
} as const

// Below this many columns the label shortens to "Myna".
const WIDE = 60

export const register: Register = (on, raw) => {
  options = readOptions(raw)

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'myna',
      description: 'Myna: /myna (read last reply), bold, summary, chat, queue, pause, stop, cost, title',
    })
    $.clock.every(1500, () => void drain($))
    const kept = ((await $.store.get('finals')) as string[] | undefined) ?? []
    await update($, finals, f => ({ ...Object.fromEntries(kept.map(k => [k, true as const])), ...f }))
    void follow($)
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (!e.agentId && e.answer.trim()) {
      await update($, lastAnswer, () => e.answer)
      await markAnswer($, e.answer)
    }
    // Naming runs after the turn has ended, in a dispatch of its own, so it never holds the turn up.
    if (!e.agentId && e.reason === 'answer' && options.nameSessions) $.clock.after(50, () => void nameIfDue($))
    return next(e)
  })

  on('command.run', { command: 'myna' }, async ($, e) => {
    const arg = e.args.trim().toLowerCase()
    if (arg === 'stop') return { text: await stop($) }
    if (arg === 'cost' || arg === 'spend') return { text: await spendReport($) }
    if (arg === 'title' || arg === 'name') {
      await namingNow($)
      await setNaming($, s => ({ ...s, manual: false }))
      // /rename can't run from inside this command; naming follows in a dispatch of its own.
      $.clock.after(50, async () => $.ui.toast(await nameSession($)))
      return { text: 'Myna: naming this session…' }
    }
    if (arg === 'pause' || arg === 'resume') return { text: await togglePause($) }
    if (arg === 'chat') {
      const material = chatText(await $.session.messages())
      if (!material.trim()) return { text: 'Myna: nothing in this conversation to summarise yet' }
      $.ui.toast('Myna: summarising the whole conversation with Claude…')
      const got = await summarise($, CHAT_PROMPT, material)
      return { text: got.text ? withTranscript(await speak($, got.text), got) : NO_SUMMARY }
    }

    const answer = await read($, lastAnswer)
    if (!answer) return { text: 'Myna: no reply in this session yet' }
    if (arg === 'queue') return { text: await enqueue($, answer) }
    if (arg === 'summary' || arg === 'summarise' || arg === 'summarize') {
      $.ui.toast('Myna: summarising this reply with Claude…')
      const got = await summarise($, REPLY_PROMPT, answer)
      return { text: got.text ? withTranscript(await speak($, got.text), got) : NO_SUMMARY }
    }
    if (arg === 'bold' || arg === 'claims') {
      const claims = boldClaims(answer)
      if (!claims) return { text: 'Myna: the last reply has no bold claims' }
      return { text: withTranscript(await speak($, claims), claims) }
    }
    return { text: await speak($, answer) }
  })

  // A name the person gives by hand stays; Myna stops renaming this session.
  // With naming on, the session's icon leads the name (one the person typed
  // in front stays theirs), and a session without a colour gets one.
  on('command.run', { command: 'rename' }, async ($, e, next) => {
    if (e.origin.kind !== 'composer' || !e.args.trim()) return next(e)
    await namingNow($)
    const typed = e.args.trim()
    const own = leadingIcon(typed)
    const name = (own && typed.slice(own.length).trim()) || typed
    await setNaming($, s => ({ ...s, manual: true, name, ...(own ? { icon: own } : {}) }))
    if (!options.nameSessions) return next(e)
    const look = await pickLook($)
    const title = own ? typed : titled(look.icon, name)
    // A command hook can't run another command; the app's title, or else /color, follows in a dispatch of its own.
    const color = look.newColor
    $.clock.after(50, async () => {
      if (!(await titleInApp($, title)) && color) await $.command.run({ command: 'color', args: color })
    })
    return next({ ...e, args: title })
  }).catch(($, e, next) => next(e))

  // A colour the person picks by hand stays, and Myna's icon moves to one of
  // that colour's; an icon the person typed stays.
  on('command.run', { command: 'color' }, async ($, e, next) => {
    if (e.origin.kind !== 'composer' || !e.args.trim()) return next(e)
    const color = e.args.trim()
    const n = await setNaming($, s => ({ ...s, color }))
    const mine = n.icon && ALL_ICONS.includes(n.icon)
    if (options.nameSessions && n.name && mine && !iconsFor(color).includes(n.icon!)) {
      const icon = await nextIcon($, color)
      await setNaming($, s => ({ ...s, icon }))
      const title = titled(icon, n.name)
      // A command hook can't run another command; the new title follows in a dispatch of its own.
      $.clock.after(50, () => setTitle($, title, null))
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    const base = await next(e)
    const text = e.props.text
    if (text.trim().length < MIN_CHARS || !isAnswer(text, await read($, finals))) return base

    const { Box, Button, Text } = $.ui.resolve(e)
    const claims = boldClaims(text)
    const waiting = (await read($, queue)).length
    const panel = (await read($, shown))[replyKey(text)]
    const now = (await read($, { plugin: 'myna-play', key: 'reading', id: replyKey(text) } as const)) ?? null
    const act = (run: () => Promise<string>) => async () => $.ui.toast(await run())

    // `body` with the word at `range` lit in `color`.
    const lit = (key: string, body: string, range: Range | null, color: string, dim = false) => {
      if (!range || range[0] < 0 || range[1] > body.length || range[0] >= range[1]) {
        return (
          <Text key={key} dimColor={dim}>
            {body}
          </Text>
        )
      }
      return (
        <Text key={key} dimColor={dim}>
          {body.slice(0, range[0])}
          <Text backgroundColor={color} color="black" bold>
            {body.slice(range[0], range[1])}
          </Text>
          {body.slice(range[1])}
        </Text>
      )
    }
    const strip = now && now.kind === 'reply' && now.at ? sentenceAround(now.spoken, now.at) : null
    const litPanel = now && now.kind === 'panel' ? now.src : null

    const icon = (id: keyof typeof ICONS, run: () => Promise<string>) => (
      <Box key={`myna-${id}-cell`} hover={{ backgroundColor: 'gray' }}>
        <Box position="absolute" top={-1} left={0} display="none" hover={{ display: 'flex' }}>
          <Text color={ICONS[id].color} bold wrap="truncate">
            {ICONS[id].name}
          </Text>
        </Box>
        <Button key={`myna-${id}`} label={ICONS[id].icon} plain onPress={act(run)} />
      </Box>
    )

    const wide = (e.viewport?.columns ?? WIDE) >= WIDE
    const title = wide ? 'Myna controls' : 'Myna'
    const queued = waiting > 0 ? (wide ? ` · ${waiting} queued` : ` ·${waiting}`) : ''

    return (
      <Box flexDirection="column">
        {base}
        <Box flexDirection="row" flexWrap="wrap" alignItems="center" columnGap={1} paddingLeft={2} marginTop={1}>
          <Text color="magenta" bold>
            {title}
            {queued && <Text dimColor>{queued}</Text>}
          </Text>
          {icon('play', () => speak($, text))}
          {claims && icon('bold', () => speakClaims($, text, claims))}
          {icon('summary', () => speakSummary($, text, text))}
          {icon('chat', () => speakChat($, text))}
          {icon('queue', () => enqueue($, text))}
          {icon('pause', () => togglePause($))}
          {icon('stop', () => stop($))}
        </Box>
        {strip && now && (
          <Box key="myna-now" flexDirection="row" columnGap={1} paddingLeft={2}>
            <Text color={ICONS.play.color}>{now.state === 'paused' ? '⏸' : '▶'}</Text>
            {lit('myna-now-text', strip.text, strip.range, ICONS.play.color, now.state === 'paused')}
          </Box>
        )}
        {panel && (
          <Box
            key="myna-transcript"
            flexDirection="column"
            borderStyle="round"
            borderColor={ICONS[panel.kind].color}
            paddingX={1}
            marginLeft={2}
          >
            <Box flexDirection="row" flexWrap="wrap" columnGap={2} alignItems="center">
              <Text color={ICONS[panel.kind].color} bold>
                {ICONS[panel.kind].icon} {PANEL[panel.kind].title}
              </Text>
              {panel.status !== 'working' && options.costLine !== 'off' && (
                <Text dimColor>{panel.cost ? costLine(panel.cost) : 'free, no Claude call'}</Text>
              )}
              <Box flexGrow={1} />
              {panel.status === 'ready' && (
                <Button key="myna-replay" label="🔁" plain onPress={act(() => speak($, panel.text))} />
              )}
              <Button key="myna-hide" label="✕" plain onPress={act(() => hide($, text))} />
            </Box>
            {panel.status === 'working' ? (
              <Text dimColor italic>
                {PANEL[panel.kind].working}
              </Text>
            ) : (
              lit('myna-transcript-text', panel.text, litPanel, ICONS[panel.kind].color, panel.status === 'failed')
            )}
          </Box>
        )}
      </Box>
    )
  })
}
