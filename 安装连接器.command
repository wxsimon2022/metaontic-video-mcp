#!/bin/zsh
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null; then
  for bin in "$HOME"/.nvm/versions/node/v*/bin(NnOn) /opt/homebrew/bin /usr/local/bin; do
    if [[ -x "$bin/node" ]]; then export PATH="$bin:$PATH"; break; fi
  done
fi
node scripts/install-workbuddy.mjs
