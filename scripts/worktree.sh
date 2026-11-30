#!/usr/bin/env bash
# 共有チェックアウトに触れずに作業するためのworktreeを作る・片付ける。
#
#   scripts/worktree.sh new <名前> [置き場所]   origin/main から claude/<名前> を切り、依存を入れる
#   scripts/worktree.sh stack <名前> <親ブランチ> [置き場所]   積み上げPR用。親ブランチから切る
#   scripts/worktree.sh remove <置き場所>        worktreeを消す（未コミットの変更があれば止まる）
#   scripts/worktree.sh prune                    消えたworktreeの記録を掃除し、一覧を出す
#
# 置き場所を省くと ${WORKTREE_ROOT:-$TMPDIR/pd-worktrees}/<名前>。
# node_modules はシンボリックリンクにせず、worktreeごとに npm ci で入れる
# （共有側の node_modules は古いことがあり、symlinkは .gitignore が効かずコミット事故になったため）。
set -euo pipefail

repo=$(git -C "$(dirname "$0")/.." rev-parse --show-toplevel)
root=${WORKTREE_ROOT:-${TMPDIR:-/tmp}/pd-worktrees}

usage() {
  sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'
  exit 1
}

create() {
  local name=$1 base=$2 dir=${3:-"$root/$1"}
  local branch="claude/${name#claude/}"
  if [ -e "$dir" ]; then
    echo "すでにあります: $dir" >&2
    exit 1
  fi
  git -C "$repo" fetch --quiet origin "${base#origin/}"
  git -C "$repo" worktree add -b "$branch" "$dir" "origin/${base#origin/}"
  (cd "$dir" && npm ci --no-audit --no-fund --loglevel=error)
  echo
  echo "作業場所: $dir"
  echo "ブランチ: $branch（元: origin/${base#origin/} $(git -C "$dir" rev-parse --short HEAD)）"
}

case "${1:-}" in
  new)
    [ $# -ge 2 ] || usage
    create "$2" main "${3:-}"
    ;;
  stack)
    [ $# -ge 3 ] || usage
    create "$2" "$3" "${4:-}"
    ;;
  remove)
    [ $# -ge 2 ] || usage
    git -C "$repo" worktree remove "$2"
    echo "消しました: $2（ブランチは残しています）"
    ;;
  prune)
    git -C "$repo" worktree prune --verbose
    git -C "$repo" worktree list
    ;;
  *)
    usage
    ;;
esac
