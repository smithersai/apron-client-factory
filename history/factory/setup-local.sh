#!/bin/sh
# Download public model and runtime once. No installer, credentials or upload.
set -eu
umask 077
dir=${1:?Provide an isolated local model directory}
mkdir -p "$dir"
pull() {
  target=$dir/$1
  if ! test -f "$target"; then
    temp=$(mktemp "$dir/download-XXXXXX")
    trap 'rm -f "$temp"' EXIT
    curl --proto '=https' --proto-redir '=https' -fsSL --retry 3 "$2" -o "$temp"
    mv "$temp" "$target"
  fi
  echo "$3  $target" | shasum -a 256 -c -
}
pull llama.tar.gz https://github.com/ggml-org/llama.cpp/releases/download/b13382/llama-b13382-bin-macos-arm64.tar.gz e55da094f98870905d23f8bfa01804c17340f1051c611ff4c0144600f1b9a044
pull qwen.gguf https://huggingface.co/Qwen/Qwen2.5-Coder-3B-Instruct-GGUF/resolve/main/qwen2.5-coder-3b-instruct-q4_k_m.gguf 724fb256bec1ff062b2f65e4569e871ad2e95ab2a3989723d1769c54294730b7
