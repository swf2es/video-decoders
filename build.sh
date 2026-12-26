#!/bin/sh
# ./build.sh : the release build, target/wasm32-unknown-unknown/release/video_decoders.wasm, whose
# bytes do not depend on where this folder and Cargo's are. The names of source files are in it, for
# panics, and are written here as if both were at the root.
set -eu
cd "$(dirname "$0")"
root=$(pwd -P)
cargo_home=${CARGO_HOME:-$HOME/.cargo}
mkdir -p "$cargo_home"
cargo_home=$(cd "$cargo_home" && pwd -P)
target=wasm32-unknown-unknown

# Added to the flags of .cargo/config.toml.
exec cargo build --locked --release --target "$target" \
  --config "target.$target.rustflags=['--remap-path-prefix=$cargo_home=/cargo','--remap-path-prefix=$root=/src']" "$@"
