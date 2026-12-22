// Both release gates run before npm ci. Only the publishing job keeps the files.
/* eslint-disable sonarjs/no-os-command-from-path -- Use runner-provided AWS CLI and tar before installing packages. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  createReadStream,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const versionPattern = /^\d+\.\d+\.\d+\.\d+$/;
const commitPattern = /^[a-f0-9]{40}$/;
const digestPattern = /^[a-f0-9]{64}$/;
const output = process.argv[2];
const bucket = process.env.S3_BUCKET;
const repository = process.env.GITHUB_REPOSITORY ?? "Sparticuz/chromium";
const revision = readFileSync("_/ec2/revision.txt", "utf8").trim();
assert.ok(bucket, "S3_BUCKET is required");
assert.match(revision, /^\d+$/);

function download(key, path) {
  mkdirSync(dirname(path), { recursive: true });
  execFileSync("aws", [
    "s3",
    "cp",
    `s3://${bucket}/${revision}/${key}`,
    path,
    "--only-show-errors",
  ]);
}

function verifyArchive(archive, files, checksums) {
  // Inspect entries without writing archive-controlled paths to the runner.
  const tar = (flags, ...args) =>
    execFileSync("tar", [flags, archive, ...args], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
  const names = tar("-tPzf").split("\n").slice(0, -1);
  const details = tar("-tvPzf").split("\n").slice(0, -1);
  const directories = new Set([
    "licenses/",
    "licenses/arm64/",
    "licenses/x64/",
  ]);
  assert.equal(names.length, details.length);
  for (const [index, name] of names.entries()) {
    if (directories.delete(name)) {
      assert.ok(details.at(index).startsWith("d"), `Not a directory: ${name}`);
      continue;
    }
    assert.ok(
      files.has(name) && details.at(index).startsWith("-"),
      `Invalid or duplicate entry: ${name}`,
    );
    const text = tar("-xOzf", name);
    assert.ok(text.length > 0, `Empty notice: ${name}`);
    if (name === "licenses/SHA256SUMS") {
      const lines = text.split("\n");
      assert.equal(lines.pop(), "");
      assert.equal(lines.length, checksums.length);
      assert.deepEqual(
        new Set(lines),
        new Set(checksums),
        "Unexpected binary checksums",
      );
    } else if (files.get(name)) {
      assert.equal(text, files.get(name), `Provenance mismatch: ${name}`);
    }
    files.delete(name);
  }
  assert.equal(files.size, 0, "Missing required notices");
}

async function verifyHash(path, expected) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  assert.equal(hash.digest("hex"), expected, `SHA-256 mismatch: ${path}`);
}

async function verifyRelease(work) {
  const manifest = join(work, "manifest.json");
  download("manifest.json", manifest);
  const build = JSON.parse(readFileSync(manifest, "utf8"));
  assert.ok(
    build.status === "success" && build.revision === revision && build.licenses,
    "Build this revision with license collection enabled before releasing",
  );
  const version = build.chrome_version;
  assert.match(version, versionPattern);
  for (const ref of [
    build.build_commit,
    build.chromium_commit,
    build.open_sans_ref,
  ])
    assert.match(ref, commitPattern);
  assert.equal(
    build.open_sans_ref,
    readFileSync("_/ec2/open-sans-ref.txt", "utf8").trim(),
    "Open Sans pin mismatch",
  );

  const files = new Map([
    ["licenses/LICENSE", ""],
    ["licenses/OFL.txt", ""],
    [
      "licenses/OPEN-SANS.txt",
      `https://github.com/googlefonts/opensans/commit/${build.open_sans_ref}\n`,
    ],
    ["licenses/SHA256SUMS", ""],
  ]);
  const binaries = new Map([["fonts.tar.br", build.fonts["fonts.tar.br"]]]);
  for (const [arch, entry] of [
    ["x64", build.x64],
    ["arm64", build.arm64],
  ]) {
    const { binaries: payloads, stripped_sha256: stripped } = entry;
    assert.match(stripped, digestPattern);
    files.set(
      `licenses/${arch}/BUILD.txt`,
      `Chromium ${version} (revision ${revision}, commit ${build.chromium_commit})\nBuild: https://github.com/${repository}/commit/${build.build_commit}\n${stripped}  chromium-${version}\n`,
    );
    for (const name of [
      "headless_shell",
      "ANGLE",
      "SwiftShader",
      "Vulkan-Loader",
      "al2023",
    ])
      files.set(`licenses/${arch}/LICENSE.${name}`, "");
    binaries.set(`${arch}/chromium.br`, payloads["chromium.br"]);
    binaries.set(`${arch}/swiftshader.tar.br`, payloads["swiftshader.tar.br"]);
    binaries.set(`${arch}/al2023.tar.br`, payloads["al2023.tar.br"]);
  }

  const checksums = [];
  for (const [key, { sha256, size }] of binaries) {
    assert.ok(Number.isSafeInteger(size) && size > 0, `Invalid size: ${key}`);
    assert.match(sha256, digestPattern);
    checksums.push(`${sha256}  bin/${key}`);
  }
  const archive = join(work, "licenses.tar.gz");
  const digest = build.licenses.sha256;
  assert.match(digest, digestPattern);
  download(`licenses/${digest}/licenses.tar.gz`, archive);
  await verifyHash(archive, digest);
  verifyArchive(archive, files, checksums);
  for (const [key, { sha256, size }] of binaries) {
    const path = join(output ? "bin" : work, key);
    download(key, path);
    assert.equal(statSync(path).size, size, `Size mismatch: ${key}`);
    await verifyHash(path, sha256);
  }
  if (output) copyFileSync(archive, output);
  console.log("Verified license archive and all release binary checksums");
}

const work = mkdtempSync(join(tmpdir(), "release-"));
try {
  await verifyRelease(work);
} finally {
  rmSync(work, { force: true, recursive: true });
}
