#!/bin/bash
# Stage stripped copies so the original Ninja outputs remain available for diagnostics.
set -euo pipefail
out=$1
archive=$2
stage="$out/swiftshader-package"
libs=(libEGL.so libGLESv2.so libvk_swiftshader.so libvulkan.so.1)
mkdir -p "$stage"
for lib in "${libs[@]}"; do
  third_party/llvm-build/Release+Asserts/bin/llvm-strip --strip-unneeded \
    -o "$stage/$lib" "$out/$lib"
done
cp "$out/vk_swiftshader_icd.json" "$stage/"
tar --create --file "$archive" -C "$stage" "${libs[@]}" vk_swiftshader_icd.json
