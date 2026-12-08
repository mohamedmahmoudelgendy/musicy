from pathlib import Path
from urllib.request import urlopen
import webbrowser
from alpha_server import Handler, ThreadingHTTPServer

url = 'http://127.0.0.1:41735/'
try:
    server = ThreadingHTTPServer(('127.0.0.1', 41735), Handler)
except OSError:
    with urlopen(url, timeout=3) as page:
        if b'Alpha Music' not in page.read(4096):
            raise RuntimeError('Port 41735 is already in use by another application.')
    webbrowser.open(url)
else:
    webbrowser.open(url)
    with server:
        server.serve_forever()
