#!/bin/bash
set -eu
cd "$(dirname "$0")/../.."
release="${APP_OUT:-$PWD/.vibe/native/release}"
out="$(dirname "$release")/observations"
mkdir -p "$out"
export MACOSX_DEPLOYMENT_TARGET=14.0
if [[ "${RELEASE_OBSERVER:-}" == 1 ]]; then
  cp "$release/observer.o" "$out/observer.o"
else
  clang -Wall -O2 -fobjc-arc -c history/native/observe.m -o "$out/observer.o"
fi
run_observer() {
  local app=$1 identifier phase
  identifier=$(uuidgen)
  for phase in first restart; do
    sandbox-exec -p '(version 1)(allow default)(deny network-outbound (remote ip "*:*"))' "$out/$app-observer" "$identifier" "$phase" > "$out/$app-$phase.json"
  done
}
(
  swiftc "$release/harbor.o" "$release/window.o" "$out/observer.o" -framework AppKit -framework Security -o "$out/Harbor-observer"
  run_observer Harbor
) & harbor=$!
(
  clang -O2 -Wl,-S "$out/observer.o" "$release/window.o" "$release/librelay.a" -framework Foundation -framework AppKit -framework Security -o "$out/Relay-observer"
  run_observer Relay
) & relay=$!
failed=0
wait "$harbor" || failed=1
wait "$relay" || failed=1
exit "$failed"
