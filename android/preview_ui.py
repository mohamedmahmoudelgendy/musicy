"""Refresh the web UI inside the installed Musicy debug app on an emulator."""

from base64 import b64encode
import os
from pathlib import Path
import re
import subprocess
import sys

PACKAGE = "app.musicy.player"
WEB_ROOT = Path(__file__).resolve().parents[1] / "app"


def main():
    sdk = os.environ.get("ANDROID_HOME") or str(Path(os.environ["LOCALAPPDATA"]) / "Android" / "Sdk")
    adb = [str(Path(sdk) / "platform-tools" / "adb.exe"), "-e"]
    installed = subprocess.check_output(
        [*adb, "shell", "run-as", PACKAGE, "ls", "code_cache"], text=True
    )
    caches = [name for name in installed.splitlines() if re.fullmatch(r"musicy-web-\d+", name)]
    if not caches:
        sys.exit("Open the installed Musicy debug app once, then run this command again.")

    cache = max(caches, key=lambda name: int(name.rsplit("-", 1)[-1]))
    root = f"code_cache/{cache}/web"
    files = sorted(path for path in WEB_ROOT.rglob("*") if path.is_file() and
                   (path.suffix in {".html", ".css", ".js"} or path.name == "genre-artwork.png"))
    subprocess.run([*adb, "shell", "am", "force-stop", PACKAGE], check=True)
    try:
        for path in files:
            relative = path.relative_to(WEB_ROOT).as_posix()
            if not re.fullmatch(r"[a-zA-Z0-9_./-]+", relative):
                raise ValueError(f"Unsupported preview filename: {relative}")
            target = f"{root}/{relative}"
            command = (
                f"mkdir -p {target.rsplit('/', 1)[0]} && "
                f"base64 -d > {target}.preview && mv {target}.preview {target}"
            )
            subprocess.run(
                [*adb, "shell", "-T", f"run-as {PACKAGE} sh -c '{command}'"],
                input=b64encode(path.read_bytes()), check=True,
            )
    finally:
        subprocess.run([*adb, "shell", "am", "start", "-n", f"{PACKAGE}/.MainActivity"], check=True)


if __name__ == "__main__":
    main()
