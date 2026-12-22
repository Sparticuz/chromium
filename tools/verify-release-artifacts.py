#!/usr/bin/env python3
"""Check the same binaries and license archive before tagging and publishing."""

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import tarfile
import tempfile
from pathlib import Path

ARCHES = ("x64", "arm64")
BINARIES = ("chromium.br", "swiftshader.tar.br", "al2023.tar.br")
NOTICES = (
    "BUILD.txt", "LICENSE.headless_shell", "LICENSE.ANGLE",
    "LICENSE.SwiftShader", "LICENSE.Vulkan-Loader", "LICENSE.al2023",
)


def digest(value):
    if not isinstance(value, str) or not re.fullmatch(r"[0-9a-f]{64}", value):
        raise ValueError("Missing or invalid SHA-256 in manifest")
    return value


def sha256(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def verify_archive(path, sha, checksums, provenance):
    if sha256(path) != sha:
        raise ValueError("License archive SHA-256 does not match manifest")
    expected = {"licenses/LICENSE", "licenses/OFL.txt", "licenses/OPEN-SANS.txt",
                "licenses/SHA256SUMS"}
    expected.update(f"licenses/{arch}/{name}" for arch in ARCHES for name in NOTICES)
    directories = {"licenses", *(f"licenses/{arch}" for arch in ARCHES)}
    with tarfile.open(path, "r:gz") as archive:
        seen = set()
        for member in archive:
            if member.name in seen or not (
                (member.isdir() and member.name in directories)
                or (member.isfile() and member.size > 0 and member.name in expected)
            ):
                raise ValueError(f"Invalid license archive member: {member.name!r}")
            seen.add(member.name)
        if not expected <= seen:
            raise ValueError("License archive is missing required files")
        sums = archive.getmember("licenses/SHA256SUMS")
        if sums.size != sum(len(line) + 1 for line in checksums):
            raise ValueError("License archive SHA256SUMS has an unexpected size")
        with archive.extractfile(sums) as file:
            if sorted(file.read().decode().splitlines()) != sorted(checksums):
                raise ValueError("License archive SHA256SUMS does not match manifest")
        for name, text in provenance.items():
            member = archive.getmember(name)
            with archive.extractfile(member) as file:
                if member.size != len(text) or file.read() != text:
                    raise ValueError(f"License archive {name} does not match manifest")


def verify_release(work, output):
    bucket = os.environ["S3_BUCKET"]
    revision = Path("_/ec2/revision.txt").read_text().strip()
    if not re.fullmatch(r"[0-9]+", revision):
        raise ValueError("Invalid Chromium revision")

    def download(key, path):
        path.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run(["aws", "s3", "cp", f"s3://{bucket}/{revision}/{key}",
                        str(path), "--only-show-errors"], check=True)

    manifest_path = work / "manifest.json"
    download("manifest.json", manifest_path)
    manifest = json.loads(manifest_path.read_text())
    if manifest.get("status") != "success" or manifest.get("revision") != revision or not manifest.get("licenses"):
        raise ValueError("Build this revision with license collection enabled before releasing")
    version = manifest["chrome_version"]
    if not isinstance(version, str) or not re.fullmatch(r"[0-9]+(?:\.[0-9]+){3}", version):
        raise ValueError("Missing or invalid Chromium version in manifest")
    for key in ("build_commit", "chromium_commit", "open_sans_ref"):
        value = manifest[key]
        if not isinstance(value, str) or not re.fullmatch(r"[0-9a-f]{40}", value):
            raise ValueError(f"Missing or invalid {key} in manifest")
    repository = os.environ.get("GITHUB_REPOSITORY", "Sparticuz/chromium")
    font_ref = manifest["open_sans_ref"]
    if font_ref != Path("_/ec2/open-sans-ref.txt").read_text().strip():
        raise ValueError("Open Sans pin does not match checkout")
    provenance = {"licenses/OPEN-SANS.txt": f"https://github.com/googlefonts/opensans/commit/{font_ref}\n".encode()}
    archive_sha = digest(manifest["licenses"]["sha256"])
    binaries = {"fonts.tar.br": manifest["fonts"]["fonts.tar.br"]}
    for arch in ARCHES:
        provenance[f"licenses/{arch}/BUILD.txt"] = (
            f"Chromium {version} (revision {revision}, commit {manifest['chromium_commit']})\n"
            f"Build: https://github.com/{repository}/commit/{manifest['build_commit']}\n"
            f"{digest(manifest[arch]['stripped_sha256'])}  chromium-{version}\n"
        ).encode()
        for name in BINARIES:
            binaries[f"{arch}/{name}"] = manifest[arch]["binaries"][name]

    checksums = []
    for key, entry in binaries.items():
        if type(entry["size"]) is not int or entry["size"] <= 0:
            raise ValueError(f"Missing or invalid manifest size for {key}")
        checksums.append(f"{digest(entry['sha256'])}  bin/{key}")

    archive_path = work / "licenses.tar.gz"
    download(f"licenses/{archive_sha}/licenses.tar.gz", archive_path)
    verify_archive(archive_path, archive_sha, checksums, provenance)

    destination = Path("bin") if output else work
    for key, entry in binaries.items():
        path = destination / key
        download(key, path)
        if path.stat().st_size != entry["size"] or sha256(path) != entry["sha256"]:
            raise ValueError(f"Downloaded binary does not match manifest: {key}")

    if output is not None:
        shutil.copyfile(archive_path, output)
    print("Verified license archive and all release binary checksums")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, help="write the verified archive to this path")
    args = parser.parse_args()
    try:
        with tempfile.TemporaryDirectory() as temp:
            verify_release(Path(temp), args.output)
    except (OSError, ValueError, KeyError, TypeError, tarfile.TarError, subprocess.CalledProcessError) as error:
        raise SystemExit(f"Release artifact verification failed: {error}") from error


if __name__ == "__main__":
    main()
