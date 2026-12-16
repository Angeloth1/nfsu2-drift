#!/usr/bin/env bash
# A tester's /ok or /fail on a feature test issue (.github/workflows/tester.yml). Env: GH_TOKEN, WHO, COMMENT,
# COMMENT_URL, ISSUE, ISSUE_BODY, TESTERS. The comment and the issue are only read as text, never run.
set -euo pipefail

REPO="$GITHUB_REPOSITORY"
lower() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]'; }

tester=no
for t in $(printf '%s' "${TESTERS:-}" | tr ',;' '  '); do
  if [ "$(lower "${t#@}")" = "$(lower "$WHO")" ]; then tester=yes; fi
done
if [ "$tester" != yes ]; then
  echo "::notice::$WHO is not in TESTERS: nothing done"
  exit 0
fi

# The build this issue is about, as feature-test.sh wrote it.
MARK=${ISSUE_BODY%%$'\n'*}
MARK=${MARK%$'\r'}
re='^<!-- feature-test version=([0-9]+\.[0-9]+\.[0-9]+) sha=([0-9a-f]{40}) -->$'
if [[ ! "$MARK" =~ $re ]]; then
  echo "::error::issue #$ISSUE has no feature-test mark"
  exit 1
fi
VER=${BASH_REMATCH[1]}
SHA=${BASH_REMATCH[2]}

HEAD=$(gh api "repos/$REPO/branches/pre-release" --jq .commit.sha)
if [ "$HEAD" != "$SHA" ]; then
  gh issue comment "$ISSUE" --body "Το pre-release άλλαξε από τότε (τώρα \`${HEAD:0:7}\`), οπότε αυτή η απάντηση δεν μετράει. Ο νέος έλεγχος έρχεται σε νέο issue." >/dev/null
  exit 0
fi

read -r CMD _ <<< "${COMMENT%%$'\n'*}"
CMD=$(lower "${CMD%$'\r'}")
case "$CMD" in
  /ok)
    gh api --silent "repos/$REPO/statuses/$SHA" -f state=success -f context=feature-test \
      -f description="Εγκρίθηκε από $WHO" -f target_url="$COMMENT_URL"
    PR=$(gh pr list --head pre-release --base main --state open --json url --jq '.[0].url // empty')
    if [ -z "$PR" ]; then
      BODY=$(mktemp)
      {
        echo "Ο tester @$WHO ενέκρινε την $VER στο #$ISSUE ([σχόλιο]($COMMENT_URL))."
        echo
        echo "- Έλεγχοι ασφαλείας, τεστ και test server: πέρασαν (τα checks του commit)"
        echo "- Εγκεκριμένο commit: $SHA"
        echo
        echo "Με το merge, το release.yml ξανατρέχει τα τεστ, ανεβάζει τον server στο Cloudflare και βγάζει το release $VER στο GitHub."
        echo
        cat "release-notes/$VER.md" 2>/dev/null || true
      } > "$BODY"
      PR=$(gh pr create --base main --head pre-release --title "Release $VER" --body-file "$BODY")
    else
      gh pr comment "$PR" --body "Ο tester @$WHO ενέκρινε και το \`${SHA:0:7}\` (#$ISSUE)." >/dev/null
    fi
    # Comment, then close: gh issue close skips its --comment when the tester closed the issue already.
    gh issue comment "$ISSUE" --body "Εγκρίθηκε από @$WHO. Pull request: $PR" >/dev/null
    gh issue close "$ISSUE" --reason completed >/dev/null 2>&1 || true
    echo "pull request: $PR"
    ;;
  /fail)
    gh api --silent "repos/$REPO/statuses/$SHA" -f state=failure -f context=feature-test \
      -f description="Ο $WHO βρήκε πρόβλημα" -f target_url="$COMMENT_URL"
    gh issue edit "$ISSUE" --add-label tester-failed >/dev/null
    gh issue comment "$ISSUE" --body "Καταγράφηκε: αυτό το commit δεν πάει στο main. Η διόρθωση πάει στο pre-release, και με το επόμενο push έρχεται νέος έλεγχος." >/dev/null
    ;;
esac
