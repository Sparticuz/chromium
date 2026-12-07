#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 2 || $2 != *.zip ]]; then
  echo "Usage: $0 <release-pack.tar> <output.zip>" >&2
  exit 2
fi

# Use only trusted release packs; extract their nested tarballs into private staging.
pack=$(CDPATH= cd -- "$(dirname -- "$1")" && pwd -P)/$(basename -- "$1")
outdir=$(CDPATH= cd -- "$(dirname -- "$2")" && pwd -P)
filename=$(basename -- "$2")
output="$outdir/$filename"
if [[ -e "$output" || -L "$output" ]]; then
  printf 'Refusing to overwrite %s\n' "$output" >&2
  exit 1
fi

umask 022
stage=$(mktemp -d "$outdir/.chromium-layer.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
browser="$stage/browser"
mkdir -p "$browser/fonts" "$browser/al2023"

tar -xOf "$pack" chromium.br | brotli -dc > "$browser/chromium"
chmod 755 "$browser/chromium"
tar -xOf "$pack" swiftshader.tar.br | brotli -dc | tar -xf - -C "$browser"
tar -xOf "$pack" al2023.tar.br | brotli -dc | tar -xf - -C "$browser/al2023"
tar -xOf "$pack" fonts.tar.br | brotli -dc | tar -xf - -C "$browser/fonts"
# The stock config does not search this layer's bundled font directory.
sed '/<\/fontconfig>/i\
  <dir>/opt/browser/fonts/fonts</dir>
' "$browser/fonts/fonts.conf" > "$stage/fonts.conf"
mv "$stage/fonts.conf" "$browser/fonts/fonts.conf"

staged_zip="$stage/$filename"
(cd "$stage" && zip -q -r -X "$staged_zip" browser)
bytes=$(LC_ALL=C unzip -l "$staged_zip" | awk 'END {print $1}')
limit=$((250 * 1024 * 1024))
if (( bytes >= limit )); then
  printf 'Layer alone is %s bytes; Lambda allows %s bytes for the function and all layers combined.\n' "$bytes" "$limit" >&2
  exit 1
fi

# Publish the completed archive without replacing an existing file.
ln "$staged_zip" "$outdir/"
printf '%s: %s bytes unzipped; %s bytes left for the function and other layers.\n' "$output" "$bytes" "$((limit - bytes))"
