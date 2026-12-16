#!/bin/bash
set -eu
cd "$(dirname "$0")"
root=$(pwd)
out="${APP_OUT:-$root/../.vibe/native/apps}"
mkdir -p "$out"
if [ -d "$root/../.vibe/native/cargo" ]; then
  export CARGO_HOME="$root/../.vibe/native/cargo" RUSTUP_HOME="$root/../.vibe/native/rustup"
  export PATH="$CARGO_HOME/bin:$PATH"
fi
export MACOSX_DEPLOYMENT_TARGET=14.0
export CARGO_TARGET_DIR="$(dirname "$out")/target"
compile_core() {
  local result
  if "$@"; then result=0; else result=$?; fi
  printf '%s\n' "$result" > "$out/$app.exit"
  return "$result"
}
# Compile the independent units concurrently. All writers own disjoint files.
# Only reuse the exact hash-checked objects in this caller's trusted build root.
export RUSTFLAGS="--remap-path-prefix=$HOME=/build --remap-path-prefix=$root=/clients"
export SDKROOT="$(xcrun --show-sdk-path)"
cache_compile() {
  local output=$1 inputs=$2 key
  shift 2
  key=$(printf '%s\n' "$SDKROOT" "$MACOSX_DEPLOYMENT_TARGET" "$inputs" "$@" | shasum -a 256)
  if [[ -f "$output" && -f "$output.receipt" && "$(cat "$output.receipt")" = "$key $(shasum -a 256 "$output")" ]]; then
    echo "Verified object hit: $output"
    return 0
  fi
  "$@"
  printf '%s %s\n' "$key" "$(shasum -a 256 "$output")" > "$output.receipt"
}
(
  app=Relay
  rustc --version > "$out/$app.compiler"
  compile_core cargo build --release --locked --offline --manifest-path rust/Cargo.toml
  cp "$CARGO_TARGET_DIR/release/librelay.a" "$out/librelay.a"
) & rust=$!
(
  app=Harbor
  swiftc --version > "$out/$app.compiler"
  cache_compile "$out/harbor.o" "$(shasum -a 256 "$out/$app.compiler" swift/src/*.swift)" \
    compile_core swiftc -whole-module-optimization -parse-as-library -O -swift-version 5 -emit-object swift/src/*.swift -o "$out/harbor.o"
) & swift=$!
(
  cache_compile "$out/window.o" "$(clang --version; shasum -a 256 support/window.{m,h})" \
    clang -Wall -O2 -fobjc-arc -c support/window.m -o "$out/window.o"
) & host=$!
if [[ "${RELEASE_OBSERVER:-}" == 1 ]]; then
  clang -Wall -O2 -fobjc-arc -c ../history/native/observe.m -o "$out/observer.o" & observer=$!
fi
clang -O2 -c support/main.c -o "$out/main.o"
finish() {
  local app=$1 bundle binary
  bundle="$out/$app.app/Contents"
  mkdir -p "$bundle/MacOS" "$bundle/Resources"
  cat > "$bundle/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>$app</string>
<key>CFBundleName</key><string>$app</string>
<key>CFBundleDisplayName</key><string>$app</string>
<key>CFBundleIdentifier</key><string>local.smithers.apron.$app</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>0.1.0</string>
<key>CFBundleVersion</key><string>1</string>
<key>NSHighResolutionCapable</key><true/>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict></plist>
PLIST
  binary="$bundle/MacOS/$app"
  if [ "$app" = Harbor ]; then
    swiftc "$out/harbor.o" "$out/main.o" "$out/window.o" -framework AppKit -framework Security -o "$binary"
  else
    clang -O2 -Wl,-S "$out/main.o" "$out/window.o" "$out/librelay.a" -framework Foundation -framework AppKit -framework Security -o "$binary"
  fi
  if LC_ALL=C grep -aqF "$HOME/" "$binary"; then
    echo "$app contains a local home directory" >&2
    return 1
  fi
  plutil -lint "$bundle/Info.plist"
  codesign --force --sign - --timestamp=none "$out/$app.app"
  codesign --verify --strict --verbose "$out/$app.app"
  shasum -a 256 "$binary"
}
failed=0
wait "$host" || failed=1
wait "$swift" || failed=1
if (( !failed )); then finish Harbor & harbor=$!; fi
wait "$rust" || failed=1
if (( !failed )); then finish Relay; fi
if [[ -n "${harbor:-}" ]]; then wait "$harbor" || failed=1; fi
if [[ -n "${observer:-}" ]]; then wait "$observer" || failed=1; fi
exit "$failed"
