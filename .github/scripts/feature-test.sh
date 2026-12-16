#!/usr/bin/env bash
# After the safety checks and the test server (.github/workflows/pre-release.yml): the test build as a GitHub
# pre-release, an issue that asks the testers (the TESTERS variable) for a feature test, and the commit status
# feature-test, pending until one of them answers /ok or /fail there (.github/scripts/tester-verdict.sh).
# Needs GH_TOKEN, TEST_SERVER, TESTERS, and the zips in dist/ (tools/build.py --crew-server "$TEST_SERVER").
set -euo pipefail

REPO="$GITHUB_REPOSITORY"
VER=$(python3 -c 'import json; print(json.load(open("manifest.json"))["version"])')
SHA=$(git rev-parse HEAD)
TAG="v$VER-test"
RUN="$GITHUB_SERVER_URL/$REPO/actions/runs/$GITHUB_RUN_ID"
ZIPS=("dist/nfsu2-drift-reporter-$VER.zip" "dist/nfsu2-drift-reporter-$VER-firefox.zip" "dist/nfsu2-scoreboard.zip")

# The test build, which talks to the test server only. A new push replaces it, and the test builds of older
# versions with it (a version bump on pre-release used to leave the last one behind).
for old in $(gh release list --limit 100 --json tagName --jq '.[].tagName | select(endswith("-test"))'); do
  gh release delete "$old" --yes --cleanup-tag >/dev/null 2>&1 || true
done
gh release create "$TAG" --prerelease --latest=false --target "$SHA" --title "$VER (test build)" \
  --notes "Για τους testers: μιλάει μόνο με τον test server ($TEST_SERVER), όχι με τον κανονικό. Commit $SHA." \
  "${ZIPS[@]}"
DL="$GITHUB_SERVER_URL/$REPO/releases/download/$TAG"

gh label create feature-test --color FBCA04 --description 'Έλεγχος από tester πριν το merge' --force >/dev/null
gh label create tester-failed --color D93F0B --description 'Ο tester βρήκε πρόβλημα' --force >/dev/null

MENTIONS=$(printf '%s' "${TESTERS:-}" | tr ',; ' '\n\n\n' | sed '/^$/d; s/^@*/@/' | paste -sd' ' -)
CHANGES=$(git log -n 40 --no-merges --format='- %s (%h)' "origin/main..$SHA" 2>/dev/null || true)
BODY=$(mktemp)
{
  echo "<!-- feature-test version=$VER sha=$SHA -->"
  echo "## Έλεγχος της $VER από tester"
  echo
  [ -n "$MENTIONS" ] && { echo "$MENTIONS"; echo; }
  echo "Οι έλεγχοι ασφαλείας και όλα τα τεστ πέρασαν, και η $VER τρέχει στον **test server**. Ώρα για δοκιμή στο παιχνίδι:"
  echo
  echo "1. Τα links του test build. Είναι δημόσια, οπότε στείλ' τα και στους testers του παιχνιδιού, που δεν χρειάζονται GitHub:"
  echo "   [Chrome / Edge]($DL/nfsu2-drift-reporter-$VER.zip) · [Firefox]($DL/nfsu2-drift-reporter-$VER-firefox.zip) · [widget]($DL/nfsu2-scoreboard.zip)"
  echo "2. Ο καθένας απενεργοποιεί την κανονική έκδοση και φορτώνει αυτή (Chrome/Edge: Load unpacked · Firefox: about:debugging)."
  echo "   Στα Widgets του παιχνιδιού μπαίνει μόνο το zip του widget, όχι αρχεία της επέκτασης."
  echo "   Μιλάει μόνο με τον test server: μια crew για το τεστ, όχι ο κωδικός της κανονικής."
  echo "   Αν οι ρυθμίσεις γράφουν «Δικός σου server», σβήστε το πεδίο «Server της crew» και πατήστε Αποθήκευση."
  echo "3. Δοκιμάζετε όσα γράφουν οι σημειώσεις παρακάτω, και ό,τι παίζετε συνήθως. Τα Live log των testers φτάνουν στον"
  echo "   test server: τα βλέπεις στη σελίδα admin (Live log → Admin του server) με server \`$TEST_SERVER\`."
  echo "4. Όταν τελειώσει ο έλεγχος, γράψε εδώ ένα σχόλιο που αρχίζει με:"
  echo "   - \`/ok\` αν όλα δουλεύουν: ανοίγει το pull request προς το main"
  echo "   - \`/fail\` και τι δεν δούλεψε: δεν ανοίγει τίποτα, η διόρθωση έρχεται με νέο έλεγχο"
  echo
  echo "---"
  echo
  cat "release-notes/$VER.md"
  echo
  if [ -n "$CHANGES" ]; then echo "### Commits"; echo; echo "$CHANGES"; echo; fi
  echo "---"
  echo "Commit \`$SHA\` · [έλεγχοι και test server]($RUN)"
} > "$BODY"

URL=$(gh issue create --title "Έλεγχος από tester: $VER (${SHA:0:7})" --label feature-test --body-file "$BODY")
NEW=${URL##*/}
echo "feature test: $URL"

# An older feature test is for code that is no longer the newest.
for n in $(gh issue list --label feature-test --state open --json number --jq '.[].number'); do
  if [ "$n" != "$NEW" ]; then
    gh issue close "$n" --reason 'not planned' --comment "Αντικαταστάθηκε από #$NEW (νέο push στο pre-release)." >/dev/null
  fi
done

gh api --silent "repos/$REPO/statuses/$SHA" -f state=pending -f context=feature-test \
  -f description='Περιμένει τον tester' -f target_url="$URL"
