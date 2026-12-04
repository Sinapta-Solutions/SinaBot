#!/usr/bin/env bash
set -euo pipefail

if [[ -n $(git status --porcelain) ]]; then
  echo 'The sync requires a clean checkout.' >&2
  exit 1
fi

merge_source() {
  local source=$1 target timestamp summary
  target=$(git rev-parse --verify --end-of-options "$2^{commit}")
  if git merge-base --is-ancestor "$target" HEAD; then
    return
  fi

  # The same inputs must produce the same candidate on a retry.
  timestamp=$(git show -s --format=%cI "$target")
  if ! GIT_AUTHOR_DATE="$timestamp" GIT_COMMITTER_DATE="$timestamp" \
    git -c user.name='github-actions[bot]' \
        -c user.email='41898282+github-actions[bot]@users.noreply.github.com' \
        merge --no-ff --no-edit -m "Merge $source at $target" "$target"; then
    summary=${GITHUB_STEP_SUMMARY:-/dev/stderr}
    {
      printf 'Merge failed for %s at `%s`.\n\n' "$source" "$target"
      printf '```text\n'
      git diff --name-only --diff-filter=U
      printf '```\n'
    } >> "$summary"
    if git rev-parse --verify --quiet MERGE_HEAD >/dev/null; then
      git merge --abort
    fi
    return 1
  fi
}

merge_source 'R3 upstream' "$1"
merge_source 'T3 Code Nightly' "$2"
