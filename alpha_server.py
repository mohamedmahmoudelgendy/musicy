"""Alpha Music local web player. Bind only to the loopback interface."""
import albumaty_provider
import providers
import network_usage
import json
import logging
import re
from collections import OrderedDict
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Lock
from urllib.parse import urlsplit, parse_qs
from requests import RequestException
import sys

if sys.platform != 'android':
    import truststore
    truststore.inject_into_ssl()
import catalog_service
from yt_dlp import YoutubeDL
import time

ROOT = Path(__file__).resolve().parent
CONTENT_POLICY = ("default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; "
                  "style-src 'self' 'unsafe-inline'; img-src 'self' https: data: blob:; "
                  "connect-src 'self' https: blob: data:; media-src 'self' https: blob:; "
                  "font-src 'self' data:; worker-src 'self'; frame-src 'none'; frame-ancestors 'none'; "
                  "base-uri 'none'; object-src 'none'; form-action 'self'")

_audio_formats = OrderedDict()
_audio_formats_lock = Lock()
_extractor_logger = logging.Logger('musicy.extractor', level=logging.CRITICAL + 1)
_attempt_id = re.compile(r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}')


def audio_format(video, quality):
    with YoutubeDL({'quiet': True, 'no_warnings': True, 'socket_timeout': 10,
                    'logger': _extractor_logger}) as client:
        info = client.extract_info('https://www.youtube.com/watch?v='+video, download=False)
    formats = [f for f in info.get('formats', []) if f.get('vcodec') == 'none'
               and f.get('acodec') not in ('none', None) and f.get('protocol') == 'https'
               and f.get('abr') and f.get('ext') in ('m4a','webm')]
    if not formats:
        raise ValueError('No audio-only format')
    if quality == 'low':
        return min(formats, key=lambda f: f['abr'])
    if quality == 'normal':
        return min(formats, key=lambda f: abs(f['abr']-96))
    return max(formats, key=lambda f: f['abr'])


def cached_audio_format(key):
    with _audio_formats_lock:
        entry = _audio_formats.pop(key, None)
        if entry and entry[0] > time.monotonic():
            _audio_formats[key] = entry
            return entry[1], True
    extracted = audio_format(*key)
    with _audio_formats_lock:
        if key in _audio_formats:
            return _audio_formats[key][1], True
        _audio_formats[key] = (time.monotonic() + 240, extracted)
        if len(_audio_formats) > 150:
            _audio_formats.popitem(last=False)
    return extracted, False


def reject_audio_format(key, rejected):
    with _audio_formats_lock:
        entry = _audio_formats.get(key)
        if entry and entry[1] is rejected:
            del _audio_formats[key]


def audio_diagnostic(query, started, stage, status, ranged, **fields):
    ids = query.get('attempt', [])
    if len(ids) == 1 and _attempt_id.fullmatch(ids[0]):
        print(json.dumps({'audioAttempt': ids[0], 'stage': stage, 'status': status,
                          'rangeRequested': ranged, 'elapsedMs': round((time.monotonic() - started) * 1000),
                          **fields}), flush=True)


class InvalidParameter(ValueError):
    pass


def parameter(query, name, limit, default=None):
    values = query.get(name)
    if values is None and default is not None:
        return default
    if not values or len(values) != 1 or not values[0].strip() or len(values[0]) > limit:
        raise InvalidParameter(name)
    if any(ord(char) < 32 or ord(char) == 127 for char in values[0]):
        raise InvalidParameter(name)
    return values[0].strip()


def artist_resource(query):
    resource = parameter(query, 'resource', 96)
    if not re.fullmatch(
        r'https://(?:open\.spotify\.com/artist/[A-Za-z0-9]{22}|www\.youtube\.com/channel/[A-Za-z0-9_-]{5,100})',
        resource
    ):
        raise InvalidParameter('resource')
    return resource


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, web_directory=None, **kwargs):
        self.on_android = web_directory is not None
        super().__init__(*args, directory=str(web_directory or ROOT / 'app'), **kwargs)
    def log_request(self, code='-', size='-'):
        # Paths may include listening and search data. Report failures by exception class only.
        return

    def send_data(self,code,data,mime='application/json'):
        body=data if isinstance(data,bytes) else json.dumps(data,ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header('Content-Type',mime)
        self.send_header('Content-Length',str(len(body)))
        if code >= 400:
            self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(body)
    def end_headers(self):
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Referrer-Policy', 'no-referrer')
        self.send_header('Cross-Origin-Resource-Policy', 'same-origin')
        if not self.path.startswith('/api/'):
            self.send_header('Cache-Control','no-cache')
            self.send_header('Content-Security-Policy', CONTENT_POLICY)
        super().end_headers()

    def local_origin_allowed(self):
        port = self.server.server_address[1]
        hosts = self.headers.get_all('Host') or []
        origins = self.headers.get_all('Origin') or []
        if len(hosts) != 1 or len(origins) > 1:
            return False
        host = hosts[0]
        allowed = {f'127.0.0.1:{port}'}
        if not self.on_android:
            allowed.update({f'localhost:{port}', f'[::1]:{port}'})
        fetch_sites = self.headers.get_all('Sec-Fetch-Site') or []
        return (host in allowed and (not fetch_sites or fetch_sites in (['none'], ['same-origin']))
                and (not origins or origins == [f'http://{host}']))

    def do_HEAD(self):
        if not self.local_origin_allowed():
            self.send_error(403, 'Local app origin required')
        elif self.path.startswith('/api/'):
            self.send_error(405, 'Method unavailable')
        else:
            super().do_HEAD()

    def do_GET(self):
        token = network_usage.private_request.set(self.headers.get('X-Musicy-Private') == '1')
        try:
            self.handle_get()
        finally:
            network_usage.private_request.reset(token)

    def handle_get(self):
        if not self.local_origin_allowed():
            return self.send_data(403, {'error': 'Local app origin required'})
        if len(self.path) > 8192 or not self.path.startswith('/') or self.path.startswith('//'):
            return self.send_data(400, {'error': 'Invalid request path'})
        path = urlsplit(self.path)
        if not path.path.startswith('/api/'):
            return super().do_GET()
        try:
            query = parse_qs(path.query, keep_blank_values=True, max_num_fields=32, errors='strict')
        except ValueError:
            return self.send_data(400, {'error': 'Invalid query parameters'})
        try:
            if path.path == '/api/local-network-usage':
                self.send_response(200)
                body = json.dumps(network_usage.snapshot()).encode()
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(body)))
                self.send_header('Cache-Control', 'no-store')
                self.end_headers()
                self.wfile.write(body)
                return
            match=re.fullmatch(r'/api/youtube-audio/([A-Za-z0-9_-]{11})',path.path)
            if match:
                quality=query.get('quality',['normal'])[0]
                if quality not in ('low','normal','high'):
                    return self.send_data(400,{'error':'Unknown quality'})
                return self.serve_youtube_audio(match[1], quality, query)
            if path.path=='/api/audio-file':
                link=query.get('url',[''])[0]
                track_id = query.get('id',[''])[0]
                if not re.fullmatch(r'[0-9]{1,10}',track_id) or not albumaty_provider.source_url(link,audio=True):
                    return self.send_data(400,{'error':'Unsupported audio source'})
                if link not in [row['url'] for row in albumaty_provider.audio_sources(track_id, include_backup=urlsplit(link).hostname=='cdn1.esm3.com')]:
                    return self.send_data(404,{'error':'Audio source changed'})
                headers={'Range': self.headers['Range']} if self.headers.get('Range') else {}
                started = time.monotonic()
                with network_usage.stream('audio', link, headers=headers, allow_redirects=False, timeout=20) as r:
                    audio_diagnostic(query, started, 'upstream', r.status_code, bool(headers),
                                     contentRange='Content-Range' in r.headers)
                    if r.status_code not in (200,206,416):
                        return self.send_data(502,{'error':'Audio unavailable'})
                    return self.send_audio(r, 'audio/mpeg', query, started, bool(headers))
            all_songs=re.fullmatch(r'/api/global/songs/([\w-]{5,100})',path.path)
            if all_songs:
                offset = parameter(query, 'offset', 5, '0')
                if not re.fullmatch(r'[0-9]{1,5}', offset):
                    raise InvalidParameter('offset')
                return self.send_data(200, catalog_service.discography(all_songs[1], int(offset)))
            if path.path in ('/api/audius/artist','/api/audius/album'):
                key=parameter(query, 'q', 120)
                if path.path.endswith('/album') and not re.fullmatch('[a-zA-Z0-9]+',key):
                    return self.send_data(400,{'error':'Unknown album'})
                return self.send_data(200,providers.audius_collection(key,path.path.endswith('/artist')))
            mb=re.fullmatch(r'/api/mb/(artist|album)/([0-9a-f-]{36})',path.path)
            if mb:
                data=catalog_service.musicbrainz_collection(mb[1], mb[2])
                return self.send_data(200,data)
            if path.path == '/api/artist-aliases':
                return self.send_data(200,providers.find_artist(parameter(query, 'q', 120)))
            if path.path == '/api/identity':
                return self.send_data(200, providers.identity(artist_resource(query)))
            if path.path == '/api/candidates':
                provider = parameter(query, 'provider', 16)
                if provider not in ('audius', 'jamendo', 'soundcloud'):
                    raise InvalidParameter('provider')
                title = parameter(query, 'title', 160)
                artist_name = parameter(query, 'artist', 160)
                return self.send_data(200, providers.candidates(provider, title, artist_name))
            if path.path == '/api/global/artist-releases':
                ids = tuple(query.get('artist', []))
                if not 1 <= len(ids) <= 3 or not all(re.fullmatch(r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}', item) for item in ids):
                    return self.send_data(400, {'error': 'Invalid artist identifiers'})
                return self.send_data(200, catalog_service.recent_artist_releases(ids))
            if path.path == '/api/global/explore':
                return self.send_data(200, catalog_service.explore(int(time.time() // 900)))
            if path.path == '/api/global/browse':
                section = parameter(query, 'section', 8)
                key = parameter(query, 'key', 32)
                if (section == 'genre' and key in catalog_service.GENRE_NAMES) or (section == 'charts' and key in ('EG', 'ZZ')):
                    result = catalog_service.browse(section, key, int(time.time() // (900 if section == 'charts' else 3600)))
                    return self.send_data(200, result)
                return self.send_data(400, {'error': 'Unknown music collection'})
            if path.path=='/api/global/search':
                return self.send_data(200,catalog_service.search(parameter(query, 'q', 120)))
            match=re.fullmatch(r'/api/global/(artist|album)/([\w-]{5,100})',path.path)
            if match:
                cursor = parameter(query, 'cursor', 24, '')
                if cursor:
                    if match[1] != 'artist' or not re.fullmatch(r'[A-Za-z0-9_-]{24}', cursor):
                        raise InvalidParameter('cursor')
                    page = catalog_service.artist_album_page(match[2], cursor)
                    return self.send_data(200 if page is not None else 410, page or {'error': 'Artist page expired'})
                return self.send_data(200,catalog_service.collection(*match.groups()))
            if path.path == '/api/albumaty/search':
                return self.send_data(200,albumaty_provider.search(parameter(query, 'q', 120)))
            match = re.fullmatch(r'/api/albumaty/sources/([0-9]{1,10})',path.path)
            if match:
                return self.send_data(200,albumaty_provider.audio_sources(match[1]))
            match = re.fullmatch(r'/api/albumaty/(tracks|collections/artist|collections/album)/([0-9]{1,10})',path.path)
            if match:
                kind, key = match.groups()
                data = catalog_service.albumaty_item(None if kind == 'tracks' else kind.split('/')[-1], key)
                return self.send_data(200,data)
            match = re.fullmatch(r'/api/albumaty/artwork/(?:(artist|album)/)?([0-9]{1,10})',path.path)
            if match:
                kind,key = match.groups()
                data = catalog_service.albumaty_item(kind, key)
                art = data.get('artworkUrl')
                if (isinstance(art, str) and len(art) <= 1024
                        and not any(ord(char) < 32 or ord(char) == 127 for char in art)
                        and albumaty_provider.source_url(art) == art):
                    self.send_response(302)
                    self.send_header('Location',art)
                    self.send_header('Cache-Control','private, max-age=900')
                    self.end_headers()
                    return
            return self.send_data(404,{'error':'Local guest mode'})
        except InvalidParameter:
            self.send_data(400, {'error': 'Invalid catalog request parameters'})
        except (BrokenPipeError,ConnectionResetError,ConnectionAbortedError):
            pass
        except LookupError:
            self.send_data(404,{'error':'Catalog item not found'})
        except Exception as e:
            print(type(e).__name__,flush=True)
            self.send_data(503,{'error':'Catalog temporarily unavailable'})

    def serve_youtube_audio(self, video, quality, query):
        started = time.monotonic()
        range_header = self.headers.get('Range')
        ranged = bool(range_header)
        key = (video, quality)
        for retry in (False, True):
            try:
                fmt, cached = cached_audio_format(key)
                audio_diagnostic(query, started, 'format', None, ranged, cached=cached, retry=retry)
                headers = dict(fmt.get('http_headers') or {})
                if ranged:
                    headers['Range'] = range_header
                with network_usage.stream('audio', fmt['url'], headers=headers, timeout=20) as response:
                    status = response.status_code
                    audio_diagnostic(query, started, 'upstream', status, ranged,
                                     retry=retry, contentRange='Content-Range' in response.headers)
                    if status in (403, 410):
                        reject_audio_format(key, fmt)
                        if cached and not retry:
                            continue
                    if status in (200, 206, 416):
                        mime = 'audio/mp4' if fmt['ext'] == 'm4a' else 'audio/webm'
                        return self.send_audio(response, mime, query, started, ranged)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                return
            except Exception:
                audio_diagnostic(query, started, 'audio-failed', None, ranged, retry=retry)
            return self.send_data(502, {'error': 'Audio unavailable'})

    def send_audio(self, response, mime, query, started, ranged):
        status = response.status_code
        self.send_response(status)
        self.send_header('Cache-Control', 'no-store' if status == 416 else 'private, max-age=1800')
        for key in ('Content-Range', 'Accept-Ranges'):
            if key in response.headers:
                self.send_header(key, response.headers[key])
        if status != 416:
            self.send_header('Content-Type', mime)
            size = response.headers.get('Content-Length', '')
            if size.isdigit():
                self.send_header('Content-Length', size)
        else:
            self.send_header('Content-Length', '0')
        self.end_headers()
        if status != 416:
            try:
                for chunk in response.iter_content(65536):
                    self.wfile.write(chunk)
            except RequestException:
                # Headers are committed. End the incomplete stream at this point.
                self.close_connection = True
                audio_diagnostic(query, started, 'body-failed', status, ranged)

if __name__=='__main__':
    ThreadingHTTPServer(('127.0.0.1',41735),Handler).serve_forever()

