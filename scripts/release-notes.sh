#!/usr/bin/env bash
# Prints the release notes of one version (Markdown) for the GitHub Release body.
#
#   scripts/release-notes.sh v1.3.0
#
# Source: the "## <version>" section of CHANGELOG.md (up to the next "## " heading).
# Fallback when the section is missing: the commit subjects since the previous tag, so a
# release never ships with an empty change log.
set -euo pipefail

tag="${1:?usage: release-notes.sh <tag>}"
version="${tag#v}"
root="$(cd "$(dirname "$0")/.." && pwd)"
changelog="$root/CHANGELOG.md"

section=""
if [[ -f "$changelog" ]]; then
  # The heading is "## 1.3.0" optionally followed by " - <date>"; the body ends at the next "## ".
  # Leading and trailing blank lines are dropped.
  section="$(awk -v v="$version" '
    /^## / { if (found) exit; split($0, a, " "); if (a[2] == v) { found = 1; next } }
    found {
      if ($0 ~ /^[[:space:]]*$/) { if (n) blank++; next }
      for (; blank > 0; blank--) print ""
      print; n++
    }
  ' "$changelog")"
fi

if [[ -n "${section//[[:space:]]/}" ]]; then
  printf '%s\n' "$section"
  exit 0
fi

echo "warning: CHANGELOG.md has no section for $version; using the commit subjects" >&2
# The tag may not exist yet (a hand-started run tags the current commit later): then HEAD is the release.
head="$tag"
git -C "$root" rev-parse -q --verify "$tag^{commit}" >/dev/null || head="HEAD"
prev="$(git -C "$root" describe --tags --abbrev=0 "$head^" 2>/dev/null || true)"
range="${prev:+$prev..}$head"
git -C "$root" log --no-merges --format='- %s' "$range" | grep -v -E '^- Release [0-9]' || echo "- Maintenance release."
