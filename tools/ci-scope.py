#!/usr/bin/env python3
"""Select the expensive PIR integration only when its inputs change.

Unknown event or unavailable base falls back to a full run. There are no
permissions or secrets in this decision; all build/test jobs remain read-only.
"""
import json
import os
from pathlib import Path
import re
import subprocess


def needs_pir(paths):
    prefixes = ("infra/", "packages/rules/", "schemas/", "examples/", ".github/")
    files = {"package.json", "package-lock.json", "tools/ci-scope.py"}
    return any(path.startswith(prefixes) or path in files for path in paths)


def main():
    event = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text())
    name = os.environ.get("GITHUB_EVENT_NAME")
    base = event.get("before") if name == "push" else event.get("pull_request", {}).get("base", {}).get("sha")
    head = os.environ.get("GITHUB_SHA", "")
    full = name not in {"push", "pull_request"}
    paths = []
    if not full:
        if not isinstance(base, str) or not re.fullmatch(r"[0-9a-f]{40}", base) or base == "0" * 40 or not re.fullmatch(r"[0-9a-f]{40}", head):
            full = True
        else:
            try:
                raw = subprocess.check_output(["git", "diff", "--name-only", "-z", base, head], stderr=subprocess.DEVNULL)
                paths = [path for path in raw.decode("utf-8").split("\0") if path]
            except (subprocess.CalledProcessError, UnicodeError):
                full = True
    pir = full or needs_pir(paths)
    value = "true" if pir else "false"
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
        output.write(f"pir={value}\n")
    print(f"PIR integration: {value}; {'full run' if full else str(len(paths)) + ' changed paths'}")


if __name__ == "__main__":
    main()
