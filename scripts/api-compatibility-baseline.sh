#!/bin/sh
set -eu

ZERO_SHA='0000000000000000000000000000000000000000'

fail() {
  printf '%s\n' "$1" >&2
  exit 1
}

validate_sha() {
  case "$2" in
    ''|*[!0-9a-fA-F]*) fail "Invalid $1" ;;
  esac
  [ "${#2}" -eq 40 ] || fail "Invalid $1"
}

validate_environment() {
  : "${EVENT_NAME:?EVENT_NAME is required}"
  : "${DEFAULT_BRANCH:?DEFAULT_BRANCH is required}"
  : "${RUNNER_TEMP:?RUNNER_TEMP is required}"
  git check-ref-format "refs/heads/$DEFAULT_BRANCH" || fail "Invalid DEFAULT_BRANCH"
  [ -d "$RUNNER_TEMP" ] || fail "Invalid RUNNER_TEMP"

  case "$EVENT_NAME" in
    pull_request)
      : "${PR_BASE_SHA:?PR_BASE_SHA is required}"
      : "${PR_BASE_REF:?PR_BASE_REF is required}"
      validate_sha PR_BASE_SHA "$PR_BASE_SHA"
      git check-ref-format "refs/heads/$PR_BASE_REF" || fail "Invalid PR_BASE_REF"
      ;;
    push)
      : "${PUSH_BEFORE_SHA:?PUSH_BEFORE_SHA is required}"
      : "${PUSH_REF:?PUSH_REF is required}"
      validate_sha PUSH_BEFORE_SHA "$PUSH_BEFORE_SHA"
      case "$PUSH_REF" in
        refs/heads/*|refs/tags/*) ;;
        *) fail "Invalid PUSH_REF" ;;
      esac
      git check-ref-format "$PUSH_REF" || fail "Invalid PUSH_REF"
      ;;
    *) fail "Unsupported EVENT_NAME" ;;
  esac
}

require_commit() {
  git cat-file -e "$1^{commit}"
}

resolve_default_sha() {
  git rev-parse --verify --end-of-options "$DEFAULT_REMOTE_REF^{commit}"
}

resolve_base_sha() {
  if [ "$EVENT_NAME" = pull_request ]; then
    printf '%s\n' "$PR_BASE_SHA"
  elif [ "$PUSH_BEFORE_SHA" = "$ZERO_SHA" ]; then
    # A newly created branch has no previous SHA; fall back to the default branch.
    resolve_default_sha
  else
    printf '%s\n' "$PUSH_BEFORE_SHA"
  fi
}

# Only the default branch is a policy authority. PRs targeting another branch
# and ordinary feature pushes cannot authorize their own waivers. On a default-branch
# push, use its previous revision so newly added waivers cannot self-approve changes.
resolve_policy_sha() {
  if [ "$EVENT_NAME" = pull_request ] && [ "$PR_BASE_REF" = "$DEFAULT_BRANCH" ]; then
    printf '%s\n' "$PR_BASE_SHA"
  elif [ "$EVENT_NAME" = push ] && [ "$PUSH_REF" = "refs/heads/$DEFAULT_BRANCH" ]; then
    printf '%s\n' "$PUSH_BEFORE_SHA"
  else
    resolve_default_sha
  fi
}

extract_file_or_empty() {
  if git cat-file -e "$1:$2" 2>/dev/null; then
    git show "$1:$2" > "$3"
  else
    : > "$3"
  fi
}

validate_environment
DEFAULT_REMOTE_REF="refs/remotes/origin/$DEFAULT_BRANCH"

# Missing history must fail rather than silently bypass the gate.
BASE_SHA=$(resolve_base_sha)
require_commit "$BASE_SHA"
POLICY_SHA=$(resolve_policy_sha)
require_commit "$POLICY_SHA"

echo "Comparing OpenAPI against $BASE_SHA"
git show "$BASE_SHA:src/config/openapi.json" > "$RUNNER_TEMP/openapi-base.json"
echo "Reading waiver policy from $POLICY_SHA"
extract_file_or_empty \
  "$POLICY_SHA" \
  ".github/oasdiff-approved-breaking-changes.txt" \
  "$RUNNER_TEMP/oasdiff-waivers.txt"
