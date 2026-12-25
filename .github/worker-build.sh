#!/usr/bin/env bash
# Installs worker-build on a GitHub runner. It makes the Worker out of the Rust in cloud/.
#
# It runs three tools and doesn't check what it downloads, so they are put where it looks for them,
# checksum-verified. Compiling it takes minutes, so the workflow keeps the result; a changed file means a
# new cache. Update it together with the worker and wasm-bindgen crates in cloud/crates/worker/Cargo.toml.
set -euo pipefail
if [ -x "$HOME/.cargo/bin/worker-build" ]; then exit; fi
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

tool() { # name, checksum, address
  curl -fsSL --retry 5 --retry-connrefused -o "$tmp/$1" "$3"
  echo "$2  $tmp/$1" | sha256sum -c -
  mkdir -p "$HOME/.cache/worker-build/$1"
  tar -xzf "$tmp/$1" --strip-components=1 -C "$HOME/.cache/worker-build/$1"
}
tool wasm-bindgen-x86_64-unknown-linux-musl-0.2.130 9687f3bb551b9f66f37ed32a40d7913a00f7962db653054e56857bc306c3227f \
  https://github.com/wasm-bindgen/wasm-bindgen/releases/download/0.2.130/wasm-bindgen-0.2.130-x86_64-unknown-linux-musl.tar.gz
tool wasm-opt-x86_64-linux-133 2dc9c7813f5375db93d96ead4b78222fcc3e2677bbb832297af4797782a37489 \
  https://github.com/WebAssembly/binaryen/releases/download/version_133/binaryen-version_133-x86_64-linux.tar.gz
tool esbuild-linux-x64-0.28.2 9573bb2233aab0f9ea7647d5cca9726113cc1768de61d66b17267f4db84488f6 \
  https://registry.npmjs.org/@esbuild/linux-x64/-/linux-x64-0.28.2.tgz
cargo install worker-build --version 0.9.0 --locked
