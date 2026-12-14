#!/usr/bin/env bash
set -euo pipefail
ROOT=$(git rev-parse --show-toplevel)
WORK=$(mktemp -d "${TMPDIR:-/tmp}/speedle-hugo.XXXXXXXX")
trap 'rm -rf "$WORK"' EXIT
HUGO_BIN="${HUGO_BIN:-}"
if [[ -z "$HUGO_BIN" ]]; then
  # The existing site theme pins Hugo 0.48. Never replace the host's toolchain.
  [[ "$(uname -s)/$(uname -m)" == Linux/x86_64 ]] || {
    echo 'Set HUGO_BIN to a compatible Hugo 0.48 binary, or run this check in Linux CI.' >&2
    exit 1
  }
  archive=https://github.com/gohugoio/hugo/releases/download/v0.48/hugo_0.48_Linux-64bit.tar.gz
  curl -fsSL --retry 3 --retry-all-errors "$archive" -o "$WORK/hugo.tar.gz" || {
    status=$?
    # The Linux runner can lose the TLS handshake at GitHub's release CDN.
    # Mirror only this public archive in CI, without curl config or redirects.
    [[ "${GITHUB_ACTIONS:-}" == true && "$status" == 35 ]] || exit "$status"
    echo 'GitHub release TLS handshake failed. Trying the pinned Hugo archive via ghfast.top.' >&2
    curl -q -fsS --connect-timeout 10 --max-time 90 --max-filesize 7606190 \
      "https://ghfast.top/$archive" -o "$WORK/hugo.tar.gz"
  }
  echo "1d26dab6445fc40aa23ecd8d49cd6fdbe8b06d722907bc97b3d32e385555b2df  $WORK/hugo.tar.gz" | sha256sum -c -
  tar -xzf "$WORK/hugo.tar.gz" -C "$WORK"
  HUGO_BIN="$WORK/hugo"
fi
HUGO_BIN="$HUGO_BIN" "$ROOT/website/build-site.sh" "$WORK/site"
node "$ROOT/website/playground-engine/tests/hugo-output.test.cjs" "$WORK/site"
