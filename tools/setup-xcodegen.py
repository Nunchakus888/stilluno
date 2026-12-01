#!/usr/bin/env python3
"""Install the pinned official XcodeGen binary and its required setting presets."""
from hashlib import sha256
from io import BytesIO
from pathlib import Path, PurePosixPath
from urllib.request import Request, urlopen
from zipfile import ZipFile
import os
import platform

VERSION = "2.49.0"
URL = f"https://github.com/yonaskolb/XcodeGen/releases/download/{VERSION}/xcodegen.zip"
SHA256 = "ae5598b33a19ad1e23e775d6648f97375c3529c970905f489358a21055b65e53"


def install_archive(archive, prefix):
    if len(archive) > 32 * 1024 * 1024 or sha256(archive).hexdigest() != SHA256:
        raise ValueError("XcodeGen archive size or SHA-256 mismatch")
    prefix = Path(prefix).resolve()
    prefix.mkdir(parents=True, exist_ok=True)
    with ZipFile(BytesIO(archive)) as bundle:
        # XcodeGen locates defaults relative to its executable: ../share/xcodegen.
        # A binary-only installation runs but silently omits essential build settings.
        for entry in bundle.infolist():
            path = PurePosixPath(entry.filename)
            if entry.is_dir() or "__MACOSX" in path.parts:
                continue
            if path.is_absolute() or ".." in path.parts or not path.parts or path.parts[0] != "xcodegen":
                raise ValueError("Unexpected XcodeGen archive layout")
            relative = path.relative_to("xcodegen")
            if relative.as_posix() == "LICENSE":
                relative = PurePosixPath("share/xcodegen/LICENSE")
            elif relative.parts[0] not in {"bin", "share"}:
                continue
            if entry.file_size > 64 * 1024 * 1024 or (entry.external_attr >> 16) & 0o170000 == 0o120000:
                raise ValueError("Unexpected XcodeGen archive entry")
            target = prefix.joinpath(*relative.parts)
            if not target.resolve().is_relative_to(prefix):
                raise ValueError("XcodeGen target escapes installation prefix")
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(bundle.read(entry))
            target.chmod(0o755 if relative.as_posix() == "bin/xcodegen" else 0o644)
    presets = prefix / "share/xcodegen/SettingPresets"
    for relative in ["base.yml", "Configs/debug.yml", "Configs/release.yml", "Platforms/iOS.yml"]:
        if not (presets / relative).is_file():
            raise ValueError(f"Missing required XcodeGen preset: {relative}")
    executable = prefix / "bin/xcodegen"
    if not executable.is_file():
        raise ValueError("Missing XcodeGen executable")
    return executable


def main():
    if platform.system() != "Darwin":
        raise SystemExit("XcodeGen CI installer requires macOS")
    with urlopen(Request(URL, headers={"User-Agent": "Stilluno-CI"}), timeout=60) as response:
        archive = response.read(32 * 1024 * 1024 + 1)
    prefix = Path(__file__).resolve().parent.parent / ".work" / "tools"
    executable = install_archive(archive, prefix)
    if path_file := os.environ.get("GITHUB_PATH"):
        with open(path_file, "a", encoding="utf-8") as handle:
            handle.write(str(executable.parent) + "\n")
    print(f"Installed XcodeGen {VERSION} with setting presets: {executable}")


if __name__ == "__main__":
    main()
