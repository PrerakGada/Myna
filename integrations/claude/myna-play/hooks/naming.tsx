// Session names, for telling 25 open sessions apart: the plain-text half.
// register.tsx holds the half that calls the engine (the validator follows
// `$` only within one file). Off unless the person turns on `nameSessions`;
// /myna title names a session on demand either way, without a colour.
//
// After the first reply, and again every 10 prompts the person sends, one
// model call names the session from every prompt so far plus the "In one
// line:" recaps Claude ends its replies with (an output rule, not this mod),
// and runs /rename only when the name changed; /rename also sets the terminal
// tab's title. The namer keeps the current name unless the work moved on. A
// /rename the person types themselves turns this off for the session; /myna
// title names it now. The first rename also gives the session a /color of its
// own, once, and an icon to lead its name, matched to that colour: the icon is
// what tells sessions apart where there is no colour (the Claude desktop app's
// session list). Name, colour and icon are kept per session id, so a resume
// keeps all three.
import type { SessionMessage } from 'claude-code'

// Prompts the person sends between one look at the name and the next.
export const RENAME_EVERY = 10

// /color's prompt-bar colours, handed out in turn across sessions (the next
// index lives in the mod's store) so sessions opened one after another differ.
export const COLORS = ['blue', 'green', 'orange', 'purple', 'pink', 'cyan', 'yellow', 'red'] as const

// The icon that leads a name: solid, colourful emoji of one code point each
// (no variation selector, so every terminal draws them full width), grouped by
// the /color they match, handed out in turn within each colour.
export const ICONS: Record<(typeof COLORS)[number], readonly string[]> = {
  blue: ['🐳', '🫐', '💎', '🦋'],
  green: ['🌵', '🍀', '🥝', '🐢'],
  orange: ['🍊', '🦊', '🔥', '🏀'],
  purple: ['🍇', '🔮', '🍆', '🪻'],
  pink: ['🌸', '🦩', '🍩', '🎀'],
  cyan: ['💧', '🧊', '🐬', '🌊'],
  yellow: ['🍋', '🌻', '🐝', '⭐'],
  red: ['🍎', '🍒', '🐞', '🍓'],
}
export const ALL_ICONS: readonly string[] = Object.values(ICONS).flat()

// The icons for a colour; any of them for one Myna doesn't hand out.
export function iconsFor(color: string | undefined): readonly string[] {
  return (color && ICONS[color as keyof typeof ICONS]) || ALL_ICONS
}

// The emoji a name typed by hand starts with, if any.
export function leadingIcon(text: string): string | null {
  return text.match(/^\p{Extended_Pictographic}️?(?:‍\p{Extended_Pictographic}️?)*/u)?.[0] ?? null
}

// A session's title: its icon, then its name.
export function titled(icon: string | undefined, name: string): string {
  return icon ? `${icon} ${name}` : name
}

export const NAME_PROMPT = `Name a terminal session so the person can tell it apart from 25 others at a glance in a tab title.
2 to 5 words. Lead with the project or product, then the work, like "Myna mod: recaps & titles" or "Gala ERP QC release".
Name the main thread of the whole session, not only the latest turn.
If there is a current name, return it exactly unless the session's main work has clearly moved to a different project or task. A better wording is not a reason to change it.
No quotes, no emoji, no trailing punctuation. Output only the name.`

// A prompt the person typed: not a tool result, a slash command's echo or its output.
export function promptText(m: SessionMessage): string | null {
  if (m.role !== 'user' || m.toolResults?.length) return null
  const text = m.text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim()
  if (!text || /^<(local-command|command-)/.test(text)) return null
  return text
}

// The "In one line:" recaps Claude ended its replies with, oldest first.
export function oneLiners(messages: readonly SessionMessage[]): string[] {
  const lines: string[] = []
  for (const m of messages) {
    if (m.role !== 'assistant') continue
    for (const hit of m.text.matchAll(/\*\*In one line:\*\*\s*(.+)/g)) lines.push(oneLine(hit[1] ?? ''))
  }
  return lines.filter(Boolean)
}

// A model's answer as one plain line.
export function oneLine(s: string, max = 220): string {
  const line = s.replace(/[*_`#>"“”]/g, '').replace(/\s+/g, ' ').trim()
  if (line.length <= max) return line
  const cut = line.lastIndexOf(' ', max - 1)
  return `${line.slice(0, cut > 0 ? cut : max - 1)}…`
}

// What the namer reads: the current name, the person's prompts (the first
// five and the last 25 of a long session) and the latest one-line recaps.
export function namingText(current: string | null, prompts: readonly string[], lines: readonly string[]): string {
  const picked = prompts.length > 30 ? [...prompts.slice(0, 5), '…', ...prompts.slice(-25)] : prompts
  return [
    `Current name: ${current ?? '(none yet)'}`,
    `The person's messages, oldest first:\n${picked.map(p => `- ${oneLine(p, 400)}`).join('\n')}`,
    lines.length ? `What happened, turn by turn:\n${lines.slice(-20).map(l => `- ${l}`).join('\n')}` : '',
  ].join('\n\n')
}

// A model's answer as a tab-sized name, without emoji (the icon is Myna's to add).
export function cleanName(text: string | null): string {
  if (!text) return ''
  const bare = text.replace(/[\p{Extended_Pictographic}‍️]/gu, '')
  return oneLine(bare, 60).replace(/[.!?:;,]+$/, '')
}
