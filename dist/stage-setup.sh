#!/usr/bin/env bash
# dist/stage-setup.sh — copy what the in-app installer runs into
# apps/macos/Resources/setup/, which Xcode bundles as Contents/Resources/setup:
#
#   setup.sh             the installer (from dist/setup.sh)
#   myna-cc-announce.py  the Claude Code hook, Stop + Notification (from hooks/)
#   daemon/              the daemon source, installed on Macs without Homebrew
#   claude-mod/          the Myna Play mod's marketplace, tests left out
#                        (from integrations/claude; the Dashboard installs it)
#
# Run by dist/build.sh and apps/macos/dev.sh before every build. The daemon,
# hook and mod copies are gitignored; setup.sh's copy is tracked.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEST="$ROOT/apps/macos/Resources/setup"

mkdir -p "$DEST"
cp "$ROOT/dist/setup.sh" "$DEST/setup.sh"
cp "$ROOT/hooks/myna-cc-announce.py" "$DEST/myna-cc-announce.py"
rm -rf "$DEST/daemon"
mkdir -p "$DEST/daemon"
cp "$ROOT/daemon/pyproject.toml" "$DEST/daemon/pyproject.toml"
rsync -a --exclude '__pycache__' --exclude '*.pyc' "$ROOT/daemon/myna" "$DEST/daemon/"
rm -rf "$DEST/claude-mod"
rsync -a --exclude '*.test.ts' --exclude '*.test.tsx' --exclude 'types/claude-code*' \
  --exclude '.claude-plugin/types' --exclude 'tsconfig.json' --exclude '.gitignore' --exclude '.DS_Store' \
  "$ROOT/integrations/claude/" "$DEST/claude-mod/"

printf 'staged installer files in %s\n' "$DEST" >&2
