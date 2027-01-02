"""Host the bundled Musicy backend on loopback inside the Android process."""
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from alpha_server import Handler
import metadata_catalog

_server = None


def start(web_directory, data_directory):
    global _server
    if _server is not None:
        return
    web = Path(web_directory)
    metadata_catalog.configure(Path(data_directory) / 'metadata-v1.sqlite3', web / 'metadata-seed.json')
    if not (web / 'index.html').is_file():
        raise RuntimeError('Bundled web files are missing')
    _server = ThreadingHTTPServer(('127.0.0.1', 41735), partial(Handler, web_directory=web))
    Thread(target=_server.serve_forever, daemon=True).start()
