#!/usr/bin/env python3
"""Install the pinned official XcodeGen binary for the macOS CI job."""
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


def main():
    if platform.system() != "Darwin":
        raise SystemExit("XcodeGen CI installer requires macOS")
    with urlopen(Request(URL, headers={"User-Agent": "Stilluno-CI"}), timeout=60) as response:
        archive = response.read(32 * 1024 * 1024 + 1)
    if len(archive) > 32 * 1024 * 1024 or sha256(archive).hexdigest() != SHA256:
        raise SystemExit("XcodeGen archive size or SHA-256 mismatch")
    target_dir = Path(__file__).resolve().parent.parent / ".work" / "tools" / "bin"
    target_dir.mkdir(parents=True, exist_ok=True)
    with ZipFile(BytesIO(archive)) as bundle:
        candidates = [entry for entry in bundle.infolist()
                      if PurePosixPath(entry.filename).name == "xcodegen"
                      and not entry.is_dir()
                      and "__MACOSX" not in PurePosixPath(entry.filename).parts]
        if len(candidates) != 1 or candidates[0].file_size > 64 * 1024 * 1024:
            raise SystemExit("Unexpected XcodeGen archive layout")
        target = target_dir / "xcodegen"
        target.write_bytes(bundle.read(candidates[0]))
        target.chmod(0o755)
    if path_file := os.environ.get("GITHUB_PATH"):
        with open(path_file, "a", encoding="utf-8") as handle:
            handle.write(str(target_dir) + "\n")
    print(f"Installed XcodeGen {VERSION}: {target}")


if __name__ == "__main__":
    main()
