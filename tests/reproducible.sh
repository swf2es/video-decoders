#!/bin/sh
# tests/reproducible.sh file.wasm : builds the sources again in another folder, with a Cargo home
# of its own that everything is fetched into, and compares with what ./build.sh made here.
set -eu
built=$(realpath "$1")
cd "$(dirname "$0")/.."
elsewhere=$(mktemp -d)
trap 'rm -rf "$elsewhere"' EXIT

mkdir -p "$elsewhere/a longer/folder"
cp -R .cargo Cargo.toml Cargo.lock rust-toolchain.toml build.sh src "$elsewhere/a longer/folder"
CARGO_HOME="$elsewhere/cargo" "$elsewhere/a longer/folder/build.sh"
again="$elsewhere/a longer/folder/target/wasm32-unknown-unknown/release/video_decoders.wasm"
cmp "$built" "$again"
sha256sum "$built" "$again"
