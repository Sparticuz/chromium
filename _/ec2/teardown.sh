#!/bin/bash
# teardown.sh — Sourced by build-chromium.sh
# Uploads shared artifacts, notifies GitHub of success, and shuts down.

echo "=== Teardown: Finalize ==="
report_progress "teardown" "Bundling licenses and finalizing build"
S3_REVISION="s3://${S3_BUCKET}/${CHROMIUM_REVISION}"
TIMESTAMP=$(date -u +"%Y-%m-%dT%H:%M:%SZ")

# Verify the fonts from this attempt before fetching their license at the same pin.
fonts_path="$LICENSE_DIR/fonts.tar.br"
aws s3 cp "$S3_REVISION/fonts.tar.br" "$fonts_path"
printf '%s  %s\n' "$FONT_SHA256" "$fonts_path" | sha256sum --check --strict
fonts_entry=$(artifact_entry "$fonts_path")
open_sans_ref=$(<"$SCRIPT_DIR/open-sans-ref.txt")
curl -fsSL "https://raw.githubusercontent.com/googlefonts/opensans/${open_sans_ref}/OFL.txt" \
  -o "$LICENSE_DIR/licenses/OFL.txt"
printf 'https://github.com/googlefonts/opensans/commit/%s\n' "$open_sans_ref" \
  > "$LICENSE_DIR/licenses/OPEN-SANS.txt"

# Consume only this attempt's ARM handoff and verify its payload and license text.
arm_manifest="$LICENSE_DIR/arm64-libs.json"
arm_payload="$LICENSE_DIR/al2023.tar.br"
arm_license="$LICENSE_DIR/licenses/arm64/LICENSE.al2023"
aws s3 cp "$S3_REVISION/arm64-libs/${BUILD_ID}.json" "$arm_manifest"
aws s3 cp "$S3_REVISION/arm64/al2023.tar.br" "$arm_payload"
arm_entry=$(artifact_entry "$arm_payload")
jq -e --argjson artifact "$arm_entry" '.artifact == $artifact' "$arm_manifest" >/dev/null
jq -jer '.license.text | strings' "$arm_manifest" > "$arm_license"
arm_license_sha=$(jq -er '.license.sha256 | select(test("^[0-9a-f]{64}$"))' "$arm_manifest")
printf '%s  %s\n' "$arm_license_sha" "$arm_license" | sha256sum --check --strict

# Build SHA256SUMS from the same binary checksums used by manifest.json.
manifest="$LICENSE_DIR/manifest.json"
jq -n --arg rev "$CHROMIUM_REVISION" --arg cv "$CHROME_VERSION" --arg ts "$TIMESTAMP" \
  --arg build_commit "$BUILD_COMMIT" --arg chromium_commit "$GIT_SHA" --arg open_sans_ref "$open_sans_ref" \
  --arg x64_sha "${stripped_sha256[x64]}" --arg arm64_sha "${stripped_sha256[arm64]}" \
  --slurpfile x64 "$LICENSE_DIR/manifest-x64.json" --slurpfile arm64 "$LICENSE_DIR/manifest-arm64.json" \
  --argjson arm_libs "$arm_entry" --argjson fonts "$fonts_entry" \
  '{revision: $rev, chrome_version: $cv, built_at: $ts, status: "success",
    build_commit: $build_commit, chromium_commit: $chromium_commit, open_sans_ref: $open_sans_ref,
    x64: {binaries: $x64[0], stripped_sha256: $x64_sha},
    arm64: {binaries: ($arm64[0] + {"al2023.tar.br": $arm_libs}), stripped_sha256: $arm64_sha},
    fonts: {"fonts.tar.br": $fonts}}' > "$manifest"
jq -r '
  (.fonts | to_entries[] | "\(.value.sha256)  bin/\(.key)"),
  (("x64", "arm64") as $arch | .[$arch].binaries | to_entries[] | "\(.value.sha256)  bin/\($arch)/\(.key)")
' "$manifest" > "$LICENSE_DIR/licenses/SHA256SUMS"

empty_notice=$(find "$LICENSE_DIR/licenses" -type f -empty -print -quit)
[[ -z "$empty_notice" ]] || notify_failure "Empty license archive member: ${empty_notice##*/}"
archive="$LICENSE_DIR/licenses.tar.gz"
tar -czf "$archive" -C "$LICENSE_DIR" licenses
archive_sha=$(sha256sum "$archive" | cut -d' ' -f1)
aws s3 cp "$archive" "$S3_REVISION/licenses/${archive_sha}/licenses.tar.gz"
jq --arg sha "$archive_sha" '.licenses = {sha256: $sha}' "$manifest" > "$manifest.complete"
aws s3 cp "$manifest.complete" "$S3_REVISION/manifest.json"

# Scrub secrets from build log before upload
sed -i "s/${GITHUB_PAT}/[REDACTED]/g" "$LOG" 2>/dev/null || true
aws s3 cp "$LOG" "$S3_REVISION/build.log" || true

# Finalize build.json only after the archive and manifest are available.
S3_BUILD="$S3_REVISION/build.json"
TMP_BUILD="/tmp/build.json"
NOW_EPOCH=$(date +%s)
ELAPSED=$(( NOW_EPOCH - BUILD_START_EPOCH ))
HOURS=$(( ELAPSED / 3600 ))
MINS=$(( (ELAPSED % 3600) / 60 ))

aws s3 cp "$S3_BUILD" "$TMP_BUILD" 2>/dev/null || echo '{}' > "$TMP_BUILD"
jq \
  --arg rev "$CHROMIUM_REVISION" \
  --argjson pr "$PR_NUMBER" \
  --arg ts "$TIMESTAMP" \
  --arg cv "$CHROME_VERSION" \
  --arg elapsed "${HOURS}h${MINS}m" \
  '
  .revision //= $rev |
  .pr_number //= $pr |
  .started_at //= $ts |
  .status = "success" |
  .chrome_version = $cv |
  .events //= [] |
  .events += [{
    phase: "completed",
    detail: "Build successful",
    timestamp: $ts,
    elapsed: $elapsed,
    status: "success",
    chrome_version: $cv
  }]
  ' "$TMP_BUILD" > "${TMP_BUILD}.tmp"
aws s3 cp "${TMP_BUILD}.tmp" "$S3_BUILD"

# Remove pending marker
aws s3 rm "$S3_REVISION/pending.json" || true

# Notify GitHub via repository_dispatch
echo "Notifying GitHub..."
curl -sf -X POST \
  -H "Authorization: token ${GITHUB_PAT}" \
  -H "Accept: application/vnd.github+json" \
  "https://api.github.com/repos/${GITHUB_REPO}/dispatches" \
  -d "{
    \"event_type\": \"build-complete\",
    \"client_payload\": {
      \"revision\": \"${CHROMIUM_REVISION}\",
      \"pr_number\": \"${PR_NUMBER}\",
      \"status\": \"success\"
    }
  }"

echo "=== Build Complete at $(date -u) ==="
# Cancel the 6-hour safety timer; shut down now
shutdown -c || true
shutdown -h now
