# Myna Play — Myna controls in Claude Code

A Claude Code mod. Under each finished Claude reply it draws one row, **Myna controls**:

| | |
|---|---|
| 🔊 Play | read the reply now, interrupting whatever Myna is reading |
| 🅱️ Bold claims | read only its bold sentences |
| 📝 Summary | one Claude call shortens the reply, then Myna reads that |
| 💬 Chat summary | one Claude call summarises the whole conversation, then Myna reads that |
| ➕ Queue | read it after what's playing |
| ⏸️ Pause / resume, ⏹️ Stop | Stop also clears the queue |

While Myna reads, the word being spoken is lit. From the keyboard: `/myna`, `/myna bold`, `/myna summary`,
`/myna chat`, `/myna queue`, `/myna pause`, `/myna stop`, `/myna cost`, `/myna title`.

It drives the Myna daemon at `http://127.0.0.1:8766`, so Myna must be running. Summary and Chat use your
Claude Code login.

## Install

From Myna: **Dashboard → Reading → Myna controls in Claude Code → Install**. Myna copies this marketplace to
`~/Library/Application Support/Myna/claude-mod` and runs:

```sh
claude plugin marketplace add ~/Library/Application\ Support/Myna/claude-mod
claude plugin install myna-play@myna
```

Then start a new Claude Code session, or run `/reload-plugins` in an open one. It needs a Claude Code with mod
support (`claude update`).

## Options

Set in the same Dashboard card, in `/config`, or with `claude plugin configure myna-play@myna`.

| Option | Default | |
|---|---|---|
| `model` | `claude-haiku-5-5` | the model Summary, Chat and session names call; or `claude-sonnet-5-5` |
| `nameSessions` | `false` | after the first reply, name the session (`/rename`) and give it a `/color` and a leading icon matched to that colour, once (the icon tells sessions apart in the Claude desktop app, which shows no colour; there the app's own title is set and nothing is posted to the conversation); look at the name again every 10 prompts, renaming only when the work moved on. A resumed session keeps all three |
| `costLine` | `off` | show each summary's cost at Claude API rates: `usd`, or `usd+inr` |

## Develop

The hooks are in `hooks/register.tsx`; session naming's plain-text half is in `hooks/naming.tsx`. Run the tests:

```sh
claude plugin test integrations/claude/myna-play
```

To run your working copy, add this repo's `integrations/claude` as the `myna` marketplace instead of Myna's
copy (a symlink into another marketplace doesn't work: Claude Code refuses hook files outside the marketplace
folder):

```sh
claude plugin marketplace add "$PWD/integrations/claude" && claude plugin install myna-play@myna
```

`dist/stage-setup.sh` bundles `integrations/claude` into Myna.app at build time, tests left out. Bump `version`
in `.claude-plugin/plugin.json` when the mod changes: Myna refreshes an installed copy on launch only when the
version differs.

## License

[MIT](../../../LICENSE).
