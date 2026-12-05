#!/usr/bin/env bash
# リポジトリの .claude/agents と .claude/skills（正本）を ~/.claude へ写す。
# Claudeのセッションはリポジトリの外（親フォルダ）から始まることが多く、プロジェクトの .claude を読まないため。
#
#   scripts/sync-claude-config.sh          差分を見せてから写す
#   scripts/sync-claude-config.sh --check  差分を見せるだけ（ずれていれば終了コード1）
#
# ~/.claude にだけあるファイルは消さない。
set -euo pipefail

repo=$(git -C "$(dirname "$0")/.." rev-parse --show-toplevel)
dest=${CLAUDE_CONFIG_DIR:-$HOME/.claude}
check=false
[ "${1:-}" = "--check" ] && check=true

changed=0
for kind in agents skills; do
  src="$repo/.claude/$kind"
  [ -d "$src" ] || continue
  if [ -d "$dest/$kind" ]; then
    out=$(diff -ru "$dest/$kind" "$src" 2>&1 | grep -v "^Only in $dest" || true)
  else
    out="（~/.claude/$kind はまだありません）"
  fi
  [ -n "$out" ] || continue
  changed=1
  echo "== $kind（- いまの ~/.claude / + リポジトリ）"
  printf '%s\n' "$out"
done

if [ "$changed" = 0 ]; then
  echo "~/.claude はリポジトリと一致しています。"
  exit 0
fi
if $check; then
  exit 1
fi
for kind in agents skills; do
  [ -d "$repo/.claude/$kind" ] || continue
  mkdir -p "$dest/$kind"
  cp -R "$repo/.claude/$kind/." "$dest/$kind/"
done
echo "写しました: $dest/{agents,skills}"
