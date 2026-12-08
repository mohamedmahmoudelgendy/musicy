import argparse
import functools
import http.server
import mimetypes
import os
import re
import shutil
import socketserver
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
import webbrowser

APP_DIR = os.path.dirname(os.path.abspath(__file__))
PREFERRED_PORT = 41731

mimetypes.add_type("application/manifest+json", ".webmanifest")
mimetypes.add_type("audio/mp4", ".m4a")
mimetypes.add_type("audio/mpeg", ".mp3")
mimetypes.add_type("image/svg+xml", ".svg")


class QuietRangeHandler(http.server.SimpleHTTPRequestHandler):
    """Static file handler with HTTP Range support for MP3/M4A seeking and PWA MIME types."""

    def log_message(self, format, *args):
        pass

    def send_head(self):
        if self.path == "/__sonora_health__":
            body = b"ok"
            self.send_response(200)
            self.send_header("Content-type", "text/plain")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self._health_body = body
            return None

        path = self.translate_path(self.path)
        if os.path.isdir(path):
            return super().send_head()
        if not os.path.exists(path):
            self.send_error(404, "File not found")
            return None

        range_header = self.headers.get("Range")
        ctype = self.guess_type(path)
        size = os.path.getsize(path)

        if range_header:
            match = re.match(r"bytes=(\d+)-(\d*)", range_header)
            if match:
                start = int(match.group(1))
                end = int(match.group(2)) if match.group(2) else size - 1
                end = min(end, size - 1)
                if start <= end < size:
                    length = end - start + 1
                    f = open(path, "rb")
                    f.seek(start)
                    self.send_response(206)
                    self.send_header("Content-type", ctype)
                    self.send_header("Accept-Ranges", "bytes")
                    self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
                    self.send_header("Content-Length", str(length))
                    self.end_headers()
                    self._range_remaining = length
                    return f

        f = open(path, "rb")
        self.send_response(200)
        self.send_header("Content-type", ctype)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(size))
        if path.endswith((".html", ".js", ".css", ".webmanifest")):
            self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self._range_remaining = size
        return f

    def do_GET(self):
        if self.path == "/__sonora_health__":
            self.send_head()
            self.wfile.write(b"ok")
            return
        super().do_GET()

    def copyfile(self, source, outputfile):
        remaining = getattr(self, "_range_remaining", None)
        if remaining is None:
            return super().copyfile(source, outputfile)
        bufsize = 64 * 1024
        try:
            while remaining > 0:
                chunk = source.read(min(bufsize, remaining))
                if not chunk:
                    break
                outputfile.write(chunk)
                remaining -= len(chunk)
        except (ConnectionResetError, BrokenPipeError):
            pass


class ReusableTCPServer(socketserver.ThreadingMixIn, socketserver.TCPServer):
    allow_reuse_address = True
    daemon_threads = True
    request_queue_size = 64


def is_existing_sonora_running(port: int) -> bool:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/__sonora_health__", timeout=0.6) as resp:
            return resp.status == 200 and resp.read() == b"ok"
    except Exception:
        return False


def start_pwa_server(use_preferred_port: bool = True):
    handler = functools.partial(QuietRangeHandler, directory=APP_DIR)
    ports_to_try = list(range(PREFERRED_PORT, PREFERRED_PORT + 10)) + [0] if use_preferred_port else [0]
    httpd = None
    for candidate_port in ports_to_try:
        try:
            httpd = ReusableTCPServer(("127.0.0.1", candidate_port), handler)
            break
        except OSError:
            continue
    if httpd is None:
        httpd = ReusableTCPServer(("127.0.0.1", 0), handler)
    port = httpd.server_address[1]
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    return httpd, port


def find_chromium_binary():
    candidates = [
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        shutil.which("msedge"),
        shutil.which("chrome"),
        shutil.which("google-chrome"),
        shutil.which("chromium"),
    ]
    for path in candidates:
        if path and os.path.exists(path):
            return path
    return None


def get_persistent_profile_dir() -> str:
    base = os.environ.get("LOCALAPPDATA") or os.path.expanduser("~")
    profile_dir = os.path.join(base, "SonoraPWA", "browser-profile")
    os.makedirs(profile_dir, exist_ok=True)
    return profile_dir


def capture_screenshot(url: str, output_path: str):
    abs_out = os.path.abspath(output_path)
    out_dir = os.path.dirname(abs_out)
    if out_dir:
        os.makedirs(out_dir, exist_ok=True)

    try:
        from playwright.sync_api import sync_playwright

        with sync_playwright() as p:
            browser_bin = find_chromium_binary()
            launch_kwargs = {"headless": True}
            if browser_bin and "msedge" in browser_bin.lower():
                launch_kwargs["channel"] = "msedge"
            elif browser_bin and "chrome" in browser_bin.lower():
                launch_kwargs["channel"] = "chrome"

            browser = p.chromium.launch(**launch_kwargs)
            context = browser.new_context(viewport={"width": 1280, "height": 820})
            page = context.new_page()
            page.goto(url, wait_until="networkidle")
            page.wait_for_selector(".media-card")
            page.wait_for_selector(".hero-card")
            page.wait_for_timeout(2000)
            page.screenshot(path=abs_out)
            context.close()
            browser.close()
            return
    except Exception:
        pass

    browser_bin = find_chromium_binary()
    if not browser_bin:
        raise RuntimeError("No Chromium/Edge browser or Playwright installation found to render screenshot.")

    temp_profile = tempfile.mkdtemp(prefix="sonora-shot-")
    try:
        cmd = [
            browser_bin,
            "--headless=new",
            "--disable-gpu",
            "--no-first-run",
            "--no-default-browser-check",
            f"--user-data-dir={temp_profile}",
            "--window-size=1280,820",
            "--virtual-time-budget=2500",
            f"--screenshot={abs_out}",
            url,
        ]
        subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    finally:
        shutil.rmtree(temp_profile, ignore_errors=True)


def open_pwa_window(url: str):
    browser_bin = find_chromium_binary()
    if browser_bin:
        # Use a dedicated browser profile so Edge/Chrome runs an independent window process
        # instead of exiting immediately by handing off to an existing browser session.
        profile_dir = get_persistent_profile_dir()
        cmd = [
            browser_bin,
            f"--user-data-dir={profile_dir}",
            f"--app={url}",
            "--no-first-run",
            "--no-default-browser-check",
            "--window-size=1240,820",
        ]
        started_at = time.monotonic()
        proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        proc.wait()

        # If the browser handed off to an already-open profile instance and exited immediately,
        # keep the local server alive only if we actually started it and fall back cleanly.
        if time.monotonic() - started_at < 2.0:
            temp_profile = tempfile.mkdtemp(prefix="sonora-win-")
            try:
                fallback_proc = subprocess.Popen(
                    [
                        browser_bin,
                        f"--user-data-dir={temp_profile}",
                        f"--app={url}",
                        "--no-first-run",
                        "--no-default-browser-check",
                        "--window-size=1240,820",
                    ],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
                fallback_proc.wait()
            finally:
                shutil.rmtree(temp_profile, ignore_errors=True)
        return

    webbrowser.open(url)
    try:
        while True:
            time.sleep(1)
    except KeyboardInterrupt:
        pass


def main():
    parser = argparse.ArgumentParser(description="Aymmora music player launcher")
    parser.add_argument("--screenshot", metavar="FILE", help="Render the PWA, save a PNG screenshot, and exit")
    args = parser.parse_args()

    if args.screenshot:
        httpd, port = start_pwa_server(use_preferred_port=False)
        url = f"http://127.0.0.1:{port}/index.html"
        try:
            capture_screenshot(url, args.screenshot)
        finally:
            httpd.shutdown()
            httpd.server_close()
        return

    # If Aymmora is already running on the preferred port, reuse its server.
    if is_existing_sonora_running(PREFERRED_PORT):
        open_pwa_window(f"http://127.0.0.1:{PREFERRED_PORT}/index.html?v=4")
        return

    httpd, port = start_pwa_server(use_preferred_port=True)
    url = f"http://127.0.0.1:{port}/index.html?v=4"
    try:
        open_pwa_window(url)
    finally:
        httpd.shutdown()
        httpd.server_close()


if __name__ == "__main__":
    main()
