#!/bin/sh
set -eu

if [ "$EVENT_NAME" = pull_request ]; then
  BASE_SHA="$PR_BASE_SHA"
elif [ "$PUSH_BEFORE_SHA" = 0000000000000000000000000000000000000000 ]; then
  # A newly created branch has no previous SHA; use the default branch.
  BASE_SHA=$(git rev-parse "refs/remotes/origin/$DEFAULT_BRANCH")
else
  BASE_SHA="$PUSH_BEFORE_SHA"
fi
# Missing history must fail rather than silently bypass the gate.
git cat-file -e "$BASE_SHA^{commit}"
echo "Comparing OpenAPI against $BASE_SHA"
git show "$BASE_SHA:src/config/openapi.json" > "$RUNNER_TEMP/openapi-base.json"
# Only the default branch is a policy authority. PRs targeting another
# branch and ordinary feature pushes cannot authorize their own waivers.
# On a default-branch push, use its previous revision so newly added
# waivers cannot approve API changes in the same push.
if [ "$EVENT_NAME" = pull_request ] && [ "$PR_BASE_REF" = "$DEFAULT_BRANCH" ]; then
  POLICY_SHA="$PR_BASE_SHA"
elif [ "$EVENT_NAME" = push ] && [ "$PUSH_REF" = "refs/heads/$DEFAULT_BRANCH" ]; then
  POLICY_SHA="$PUSH_BEFORE_SHA"
else
  POLICY_SHA=$(git rev-parse "refs/remotes/origin/$DEFAULT_BRANCH")
fi
git cat-file -e "$POLICY_SHA^{commit}"
echo "Reading waiver policy from $POLICY_SHA"
if git cat-file -e "$POLICY_SHA:.github/oasdiff-approved-breaking-changes.txt" 2>/dev/null; then
  git show "$POLICY_SHA:.github/oasdiff-approved-breaking-changes.txt" > "$RUNNER_TEMP/oasdiff-waivers.txt"
else
  : > "$RUNNER_TEMP/oasdiff-waivers.txt"
fi
