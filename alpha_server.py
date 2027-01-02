"""Alpha Music local web player. Bind only to the loopback interface."""
import albumaty_provider
import metadata_catalog
import providers
import network_usage
import json
import logging
import re
from collections import OrderedDict
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Condition, Lock
from urllib.parse import urlsplit, urljoin, parse_qs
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
_format_locks = [Lock() for _ in range(32)]
_START_BYTES = 64 * 1024
_STREAM_BYTES = 128 * 1024
_PREFIX_BYTES = _START_BYTES + _STREAM_BYTES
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
    # Metadata, a seek and a foreground selection can race on the same ID.
    # Serialize just that stripe, never hold the cache lock during extraction.
    with _format_locks[hash(key) % len(_format_locks)]:
        return _resolve_audio_format(key)


def _resolve_audio_format(key):
    with _audio_formats_lock:
        entry = _audio_formats.pop(key, None)
        if entry and entry[0] > time.monotonic():
            # Active range continuations reuse the URL. A 403/410 still
            # invalidates it immediately, regardless of this idle timeout.
            _audio_formats[key] = (time.monotonic() + 240, entry[1])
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


def valid_audio_response_range(requested, status, content_range):
    """Reject ignored or mismatched ranges before forwarding a large body."""
    if status == 416:
        return True
    if not requested:
        return status == 200
    match = re.fullmatch(r'bytes=(\d+)-(\d*)', requested)
    if not match:
        return False
    start, end = int(match[1]), match[2]
    if end and int(end) < start:
        return False
    if status == 200:
        return start == 0 and not end
    returned = re.fullmatch(r'bytes (\d+)-(\d+)/(\d+|\*)', content_range or '')
    return bool(status == 206 and returned and int(returned[1]) == start
                and int(returned[2]) >= start and (not end or int(returned[2]) <= int(end)))


class SeekPriority:
    """Wake a paced response even when Chromium seeks inside its pending range."""
    def __init__(self):
        self.condition = Condition()
        self.key = None
        self.remaining = 0
        self.until = 0

    def signal(self, path, seeking):
        with self.condition:
            # One foreground player. Retain neither URLs nor track identifiers.
            self.key = hash(path)
            self.remaining = 384 * 1024 if seeking else 0
            self.until = time.monotonic() + 4
            self.condition.notify_all()

    def wait(self, path, size, deadline):
        key = hash(path)
        with self.condition:
            while True:
                now = time.monotonic()
                if self.key == key and self.remaining >= size and now < self.until:
                    self.remaining -= size
                    return True
                if now >= deadline:
                    return False
                self.condition.wait(deadline - now)


_seek_priority = SeekPriority()


class DecoderPrefixes:
    """Short-lived opening bytes for the active and standby Android decoders."""
    def __init__(self):
        self.entries = OrderedDict()
        self.lock = Lock()

    def read(self, fmt, offset):
        with self.lock:
            entry = self.entries.get(id(fmt))
            if not entry:
                return
            _, expires, total, data = entry
            if time.monotonic() >= expires:
                del self.entries[id(fmt)]
            elif offset < len(data):
                return total, data[offset:offset + _STREAM_BYTES]

    def append(self, fmt, offset, total, chunk):
        if offset >= _PREFIX_BYTES or offset + len(chunk) > total:
            return
        with self.lock:
            entry = self.entries.get(id(fmt))
            if offset == 0:
                data = bytearray()
            elif entry and entry[2] == total and len(entry[3]) == offset:
                data = entry[3]
            else:
                return
            data.extend(chunk[:_PREFIX_BYTES - offset])
            # Reference identity binds the prefix to this exact resolved format,
            # including quality. Re-extraction cannot use an earlier response.
            self.entries[id(fmt)] = (fmt, time.monotonic() + 240, total, data)
            self.entries.move_to_end(id(fmt))
            if len(self.entries) > 2:
                self.entries.popitem(last=False)


_decoder_prefixes = DecoderPrefixes()


def android_audio_range(requested, abr):
    """Bound open media reads. Leave explicit ranges, downloads and desktop alone."""
    match = re.fullmatch(r'bytes=(\d+)-', requested or '')
    if not match:
        return requested, None
    start = int(match[1])
    # Give Chromium enough for metadata and instant playback. Once playing,
    # limit each upstream read and deliver it a little faster than real time.
    # This also bounds bytes queued in upstream TLS/TCP buffers on a skip.
    size = _START_BYTES if start < _START_BYTES else _STREAM_BYTES
    rate = max(8192, round(abr * 125 * 1.15))
    return f'bytes={start}-{start + size - 1}', rate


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

    def do_POST(self):
        if self.path == '/api/catalog/metadata':
            if not self.local_origin_allowed() or self.headers.get('Content-Type', '').split(';')[0] != 'application/json':
                return self.send_data(403, {'error': 'Local JSON required'})
            try:
                size = int(self.headers.get('Content-Length', '0'))
                if not 0 < size <= 2 * 1024 * 1024:
                    return self.send_data(413, {'error': 'Invalid metadata size'})
                metadata_catalog.save(json.loads(self.rfile.read(size)))
                return self.send_data(200, {})
            except (ValueError, TypeError, KeyError):
                return self.send_data(400, {'error': 'Invalid metadata'})
        # A local pacing hint only. Never resolve or request the supplied path.
        path = self.headers.get('X-Musicy-Audio', '')
        if (not self.on_android or not self.local_origin_allowed()
                or self.path not in ('/api/local-seek/start', '/api/local-seek/end')
                or len(path) > 8192 or not path.startswith(('/api/youtube-audio/', '/api/audio-file?'))):
            return self.send_data(403, {'error': 'Invalid seek hint'})
        _seek_priority.signal(path, self.path.endswith('/start'))
        self.send_data(200, {})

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
            if path.path == '/api/authorized-download':
                title = parameter(query, 'title', 160)
                artist_name = parameter(query, 'artist', 160)
                automatic = query.get('automatic') == ['1']
                provider_id = query.get('id', [None])[0]
                album = query.get('album', [None])[0]
                duration = query.get('duration', [None])[0]
                if automatic and (not provider_id or not re.fullmatch(r'[1-9][0-9]*', provider_id)):
                    return self.send_data(400, {'error': 'Recording identity required'})
                matches = [row for row in providers.jamendo_candidates(title, artist_name)
                           if row.get('downloadable') and row.get('title', '').strip().casefold() == title.casefold()
                           and row.get('artist', '').strip().casefold() == artist_name.casefold()]
                if len(matches) != 1:
                    return self.send_data(404, {'error': 'Authorized download unavailable'})
                match = matches[0]
                if ((provider_id and match.get('providerId') != provider_id)
                        or (album and (match.get('album') or '').strip().casefold() != album.strip().casefold())
                        or (duration and str(match.get('duration')) != duration)
                        or (automatic and match.get('permission') != providers.SMART_DOWNLOAD_LICENSE)):
                    return self.send_data(404, {'error': 'Authorized download unavailable'})
                limit = (20 if automatic else 60) * 1024 * 1024
                url = match.get('downloadUrl')
                started = time.monotonic()
                for _ in range(4):
                    if not providers.jamendo_download_url({'audiodownload_allowed': True, 'audiodownload': url}):
                        break
                    with network_usage.stream('audio', url, allow_redirects=False, timeout=20) as response:
                        if response.status_code in (301, 302, 303, 307, 308):
                            url = urljoin(url, response.headers.get('Location', ''))
                            continue
                        content_type = response.headers.get('Content-Type', '').split(';')[0].lower()
                        size = response.headers.get('Content-Length', '')
                        if (response.status_code != 200 or not content_type.startswith('audio/')
                                or not size.isdigit() or not 0 < int(size) <= limit):
                            break
                        return self.send_audio(response, content_type, query, started, False, no_store=True)
                return self.send_data(502, {'error': 'Authorized download unavailable'})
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
                requested = self.headers.get('Range')
                bounded, rate = android_audio_range(requested, 320) if self.on_android else (requested, None)
                headers = {'Range': bounded} if bounded else {}
                started = time.monotonic()
                with network_usage.stream('audio', link, headers=headers, allow_redirects=False, timeout=20) as r:
                    audio_diagnostic(query, started, 'upstream', r.status_code, bool(headers),
                                     contentRange='Content-Range' in r.headers)
                    if r.status_code not in (200,206,416):
                        return self.send_data(502,{'error':'Audio unavailable'})
                    return self.send_audio(r, 'audio/mpeg', query, started, bool(headers), rate=rate)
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
                if provider == 'jamendo' and query.get('purpose') == ['download']:
                    return self.send_data(200, [row for row in providers.jamendo_candidates(title, artist_name)
                                                if row['downloadable'] and (query.get('automatic') != ['1']
                                                    or row.get('permission') == providers.SMART_DOWNLOAD_LICENSE)])
                return self.send_data(200, providers.candidates(provider, title, artist_name))
            if path.path == '/api/global/artist-releases':
                ids = tuple(query.get('artist', []))
                if not 1 <= len(ids) <= 3 or not all(re.fullmatch(r'UC[A-Za-z0-9_-]{22}', item) for item in ids):
                    return self.send_data(400, {'error': 'Invalid artist identifiers'})
                return self.send_data(200, catalog_service.youtube_artist_releases(ids))
            if path.path == '/api/global/explore':
                return self.send_data(200, catalog_service.explore(int(time.time() // 900)))
            if path.path == '/api/global/browse':
                section = parameter(query, 'section', 8)
                key = parameter(query, 'key', 32)
                if (section == 'genre' and key in catalog_service.GENRE_NAMES) or (section == 'charts' and key in ('EG', 'ZZ')):
                    result = catalog_service.browse(section, key, int(time.time() // (900 if section == 'charts' else 3600)))
                    return self.send_data(200, result)
                return self.send_data(400, {'error': 'Unknown music collection'})
            if path.path == '/api/catalog/metadata':
                return self.send_data(200, metadata_catalog.snapshot())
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
                mime = 'audio/mp4' if fmt['ext'] == 'm4a' else 'audio/webm'
                rate = None
                if ranged:
                    headers['Range'], rate = (android_audio_range(range_header, fmt['abr'])
                                              if self.on_android else (range_header, None))
                replay = rate and not network_usage.private_request.get() and 'If-Range' not in self.headers
                if replay:
                    offset = int(range_header[6:-1])
                    prefix = _decoder_prefixes.read(fmt, offset)
                    if prefix:
                        total, body = prefix
                        self.send_response(206)
                        self.send_header('Accept-Ranges', 'bytes')
                        self.send_header('Content-Range', f'bytes {offset}-{offset + len(body) - 1}/{total}')
                        self.send_header('Content-Length', str(len(body)))
                        self.send_header('Content-Type', mime)
                        self.send_header('Cache-Control', 'private, max-age=1800')
                        self.end_headers()
                        return self.wfile.write(body)
                with network_usage.stream('audio', fmt['url'], headers=headers, timeout=20) as response:
                    status = response.status_code
                    audio_diagnostic(query, started, 'upstream', status, ranged,
                                     retry=retry, contentRange='Content-Range' in response.headers)
                    if status in (403, 410):
                        reject_audio_format(key, fmt)
                        if cached and not retry:
                            continue
                    if status in (200, 206, 416):
                        return self.send_audio(response, mime, query, started, ranged, rate=rate,
                                               replay_format=fmt if replay else None)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                return
            except Exception:
                audio_diagnostic(query, started, 'audio-failed', None, ranged, retry=retry)
            return self.send_data(502, {'error': 'Audio unavailable'})

    def send_audio(self, response, mime, query, started, ranged, no_store=False, rate=None, replay_format=None):
        status = response.status_code
        if not valid_audio_response_range(self.headers.get('Range'), status, response.headers.get('Content-Range')):
            audio_diagnostic(query, started, 'range-rejected', status, ranged)
            return self.send_data(502, {'error': 'Audio source does not support the requested range'})
        self.send_response(status)
        self.send_header('Cache-Control', 'no-store' if no_store or status == 416 else 'private, max-age=1800')
        if 'Content-Range' in response.headers:
            self.send_header('Content-Range', response.headers['Content-Range'])
        if status == 206:
            self.send_header('Accept-Ranges', 'bytes')
        elif 'Accept-Ranges' in response.headers:
            self.send_header('Accept-Ranges', response.headers['Accept-Ranges'])
        if status != 416:
            self.send_header('Content-Type', mime)
            size = response.headers.get('Content-Length', '')
            if size.isdigit():
                self.send_header('Content-Length', size)
        else:
            self.send_header('Content-Length', '0')
        self.end_headers()
        if status != 416:
            forwarded = 0
            offset = int(self.headers['Range'][6:-1]) if rate else 0
            total = response.headers.get('Content-Range', '').split('/')[-1]
            remember = (replay_format and status == 206 and total.isdigit() and offset < _PREFIX_BYTES
                        and 'no-store' not in response.headers.get('Cache-Control', '').lower()
                        and response.headers.get('Content-Encoding', 'identity') == 'identity')
            # Chromium may return from the end index to a partially consumed
            # first block. Do not pace that short metadata continuation.
            initial = _START_BYTES if offset < _START_BYTES else 0
            body_start = time.monotonic()
            try:
                for chunk in response.iter_content(16384):
                    if remember:
                        _decoder_prefixes.append(replay_format, offset + forwarded, int(total), chunk)
                    if rate:
                        network_usage.observe_response('audio', response)
                        deadline = body_start + max(0, forwarded - initial) / rate
                        if _seek_priority.wait(self.path, len(chunk), deadline):
                            # Normal playback resumes from the new offset, with
                            # no delay to pay back the accelerated seek bytes.
                            body_start = time.monotonic()
                            initial = forwarded
                    self.wfile.write(chunk)
                    forwarded += len(chunk)
                audio_diagnostic(query, started, 'body-complete', status, ranged, bytesForwarded=forwarded)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                self.close_connection = True
                audio_diagnostic(query, started, 'client-disconnected', status, ranged, bytesForwarded=forwarded)
            except RequestException:
                # Headers are committed. End the incomplete stream at this point.
                self.close_connection = True
                audio_diagnostic(query, started, 'body-failed', status, ranged, bytesForwarded=forwarded)

if __name__=='__main__':
    ThreadingHTTPServer(('127.0.0.1',41735),Handler).serve_forever()

