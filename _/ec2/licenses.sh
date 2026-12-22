#!/bin/bash
artifact_entry() {
  local size sha
  size=$(stat -c%s "$1") && (( size > 0 )) &&
    sha=$(sha256sum "$1" | cut -d' ' -f1) || return 1
  jq -n --argjson size "$size" --arg sha "$sha" '{size: $size, sha256: $sha}'
}

al2023_licenses() {
  local file
  # nss-softokn shares the NSS license and has no separate license file.
  rpm -q --qf '%{NEVRA}: %{LICENSE}\n' nss nss-util nss-softokn nss-softokn-freebl nspr expat
  for file in /usr/share/licenses/{nss,nss-util,nss-softokn-freebl,expat}/COPYING /usr/share/licenses/nspr/LICENSE; do
    test -s "$file"
    printf '\n--- %s ---\n' "$file"
    cat "$file"
  done
}