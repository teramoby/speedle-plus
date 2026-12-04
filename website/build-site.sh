#!/usr/bin/env bash
set -euo pipefail
ROOT=$(git rev-parse --show-toplevel)
OUT=${1:?Pass an explicit output directory}
HUGO_BIN=${HUGO_BIN:-hugo}
"$HUGO_BIN" version | grep -E 'v0\.48([ /-]|$)'
"$HUGO_BIN" --source "$ROOT/docs/hugo" --destination "$OUT"
python3 "$ROOT/website/localize-links.py" "$OUT"
python3 "$ROOT/website/generate-llms.py" --output "$OUT"

# Carry the unlisted AAuth translations through site rebuilds without adding
# them to Hugo's content, sitemap, or the public language switcher.
if [[ -d "$ROOT/docs/aauth" && ! "$OUT/aauth" -ef "$ROOT/docs/aauth" ]]; then
  mkdir -p "$OUT/aauth"
  cp -R "$ROOT/docs/aauth/." "$OUT/aauth/"
fi
