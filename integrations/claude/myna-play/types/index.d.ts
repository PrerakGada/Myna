export type LastAnswer = string | null
export type Queued = string[]
export type ShownKind = 'summary' | 'bold' | 'chat'
/** One summary call's tokens and its price at Claude API rates. */
export type Cost = { input: number; output: number; cacheRead: number; cacheWrite: number; usd: number; reused?: boolean }
/** Claude calls added up; `since` is set on the all-time total only. */
export type Spend = { calls: number; input: number; output: number; cacheRead: number; cacheWrite: number; usd: number; since?: string }
/** What Myna calls Claude for. */
export type SpendKind = 'summaries' | 'names'
export type SpendBy = Partial<Record<SpendKind, Spend>>
/**
 * A session's name as Myna keeps it, in the store under its session id: `manual` once the person renamed it
 * themselves; `namedAt`, the prompt count at Myna's last look; `color` once it has one ('its own' for a session
 * that came with one before Myna kept records); `icon`, the emoji that leads its title, once it has one.
 */
export type Naming = { name: string | null; manual: boolean; namedAt: number | null; color?: string; icon?: string }
/** What Myna was given for a reply block, keyed by replyKey(block text). */
export type Shown = Record<string, { kind: ShownKind; status: 'working' | 'ready' | 'failed'; text: string; cost?: Cost }>

/** The models Summary, Chat and session names may call. */
export type ModelId = 'claude-haiku-5-5' | 'claude-sonnet-5-5'
/** A model's Claude API list prices, USD per million tokens. */
export type Price = { input: number; output: number; cacheRead: number; cacheWrite: number }
/** The person's choices, from plugin.json `userConfig`. */
export type Options = { model: ModelId; nameSessions: boolean; costLine: 'off' | 'usd' | 'usd+inr' }

/** Answer keys (finalKeys) of every reply that ended a turn: only those get controls. */
export type Finals = Record<string, true>

/** A character range, [start, end). */
export type Range = [number, number]
/**
 * The word Myna is reading in a reply block, from the daemon's
 * /reading/events feed. `panel`: the block's transcript box is being read
 * (Summary, Bold, Chat); `reply`: the reply itself (Play, Queue).
 */
export type Now = {
  id: string
  kind: 'panel' | 'reply'
  state: 'preparing' | 'playing' | 'paused'
  /** The word in the text the mod sent; null when cleanup added the word. */
  src: Range | null
  /** The word in `spoken`, the text Myna actually reads. */
  at: Range | null
  spoken: string
}

declare module 'claude-code' {
  interface PluginState {
    'myna-play': {
      lastAnswer: LastAnswer
      queue: Queued
      shown: Shown
      spend: SpendBy
      naming: Naming
      /** Per reply block, by replyKey(): the word being read there, if any. */
      reading: StateFamily<Now | null>
      /** The replyKey() whose `reading` member is set, so it can be cleared. */
      readingOwner: string | null
      finals: Finals
    }
  }
}
