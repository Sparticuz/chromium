"""Render a self-contained page using the layer; no pip or Node dependencies."""

from contextlib import closing, suppress
import http.client
import json
import os
from pathlib import Path
import signal
import subprocess
import tempfile
import time
from urllib.parse import quote

BROWSER = "/opt/browser"
MARKER = "Chromium layer works"


def lambda_handler(event, context):
    # Apply the layer's environment only to Chromium, not to other children.
    libraries = os.environ.get("LD_LIBRARY_PATH")
    env = {
        **os.environ,
        "FONTCONFIG_PATH": f"{BROWSER}/fonts",
        "LD_LIBRARY_PATH": f"{BROWSER}/al2023/lib" + (f":{libraries}" if libraries else ""),
    }
    page = "<title>Loading</title><script>document.title = 'Chromium layer ' + 'works';</script>"
    with tempfile.TemporaryDirectory(prefix="chromium-", dir="/tmp") as profile:
        with subprocess.Popen(
            [
                f"{BROWSER}/chromium",
                "--no-sandbox",
                "--disable-dev-shm-usage",
                f"--user-data-dir={profile}",
                "--remote-debugging-port=0",
                f"data:text/html,{quote(page)}",
            ],
            env=env,
            start_new_session=True,
        ) as browser:
            try:
                port_file = Path(profile) / "DevToolsActivePort"
                deadline = time.monotonic() + 20
                while time.monotonic() < deadline:
                    # Do not reap the browser until after signaling its process group.
                    status = os.waitid(os.P_PID, browser.pid, os.WEXITED | os.WNOHANG | os.WNOWAIT)
                    if status is not None:
                        raise RuntimeError(f"Chromium exited with status {status.si_status}")
                    if port_file.is_file():
                        lines = port_file.read_text().splitlines()
                        if lines and lines[0].isdigit():
                            # Use only the loopback DevTools endpoint, not a proxy.
                            connection = http.client.HTTPConnection("127.0.0.1", int(lines[0]), timeout=1)
                            with closing(connection), suppress(OSError, http.client.HTTPException, ValueError):
                                connection.request("GET", "/json/list")
                                response = connection.getresponse()
                                targets = json.load(response) if response.status == 200 else None
                                if isinstance(targets, list) and any(
                                    isinstance(target, dict) and target.get("title") == MARKER
                                    for target in targets
                                ):
                                    return {"rendered": MARKER}
                    time.sleep(0.1)
                raise TimeoutError("Chromium did not render the smoke-test page")
            finally:
                # Stop the whole browser group before removing its disposable profile.
                with suppress(ProcessLookupError):
                    os.killpg(browser.pid, signal.SIGKILL)
