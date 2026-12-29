"""Alpha Music local web player. Bind only to the loopback interface."""
import albumaty_provider
import providers
import network_usage
import functools
import json
import re
import secrets
import threading
from concurrent.futures import ThreadPoolExecutor, wait
from contextvars import copy_context
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit, parse_qs
import sys

if sys.platform != 'android':
    import truststore
    truststore.inject_into_ssl()
import requests
from ytmusicapi import YTMusic
from ytmusicapi.navigation import CAROUSEL_CONTENTS, GRID_ITEMS, SECTION_LIST, SINGLE_COLUMN_TAB, nav
from ytmusicapi.parsers.browsing import parse_playlist
from ytmusicapi.parsers.library import parse_albums
from ytmusicapi.navigation import GRID, SECTION_LIST_ITEM
from ytmusicapi.continuations import CONTINUATION_ITEMS, get_continuation_params, get_continuation_token
from ytmusicapi.navigation import CONTENT, SECTION, TWO_COLUMN_RENDERER
from ytmusicapi.parsers.playlists import parse_playlist_items
from yt_dlp import YoutubeDL
import time

ROOT = Path(__file__).resolve().parent
POOL = ThreadPoolExecutor(max_workers=6)
CONTENT_POLICY = ("default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; "
                  "style-src 'self' 'unsafe-inline'; img-src 'self' https: data: blob:; "
                  "connect-src 'self' https: blob: data:; media-src 'self' https: blob:; "
                  "font-src 'self' data:; worker-src 'self'; frame-src 'none'; frame-ancestors 'none'; "
                  "base-uri 'none'; object-src 'none'; form-action 'self'")

@functools.lru_cache(maxsize=150)
def audio_format(video, quality, cache_window):
    with YoutubeDL({'quiet': True, 'no_warnings': True, 'socket_timeout': 10}) as client:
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

def yt():
    client = YTMusic(language='en')
    client._session.request = partial(client._session.request, timeout=(4, 8))
    return client

def picture(item):
    images = []
    for image in item.get('thumbnails') or []:
        url = image.get('url') if isinstance(image, dict) else None
        if not isinstance(url, str) or len(url) > 1024:
            continue
        try:
            parsed = urlsplit(url)
            if (parsed.scheme != 'https' or parsed.netloc != parsed.hostname or parsed.fragment
                    or not re.fullmatch(r'i\d*\.ytimg\.com|yt3\.(?:ggpht|googleusercontent)\.com|lh\d+\.googleusercontent\.com', parsed.hostname or '')
                    or parsed.path in ('', '/') or re.search(r'\.(?:mp3|mp4|m4a|webm|ogg|wav|flac)(?:$|/)', parsed.path, re.I)
                    or set(parse_qs(parsed.query, keep_blank_values=True)) - {'sqp','rs','w','h'}):
                continue
        except ValueError:
            continue
        width = image.get('width')
        images.append((width if isinstance(width, int) else 0, url))
    if not images:
        return ''
    return min(images, key=lambda item: (item[0] < 160, abs(item[0] - 256)))[1]

def artist(item):
    key = item.get('browseId') or item.get('channelId')
    return dict(id='yt-'+key, artistId='artist:yt:'+key, title=item.get('artist') or item.get('name'),
                externalIds={'youtube':key}, artworkUrl=picture(item))

def song(item, album=None, image='', album_credits=None):
    video = item.get('videoId')
    credits = item.get('artists') or album_credits or []
    if not item.get('title') or (not album and (not video or not credits or item.get('isAvailable') is False)):
        return None
    if not album and item.get('videoType') not in (None, 'MUSIC_VIDEO_TYPE_ATV'):
        return None
    if not video or item.get('isAvailable') is False:
        return dict(id='unavailable-'+str(item.get('trackNumber', item['title'])),title=item['title'],
                    artist=', '.join(c['name'] for c in credits), album=album['name'], playable=False)
    lead = credits[0] if credits else {}
    album_id = (album or item.get('album') or {}).get('id')
    if album_id and not album_id.startswith('yt-'):
        album_id = 'yt-' + album_id
    return dict(id='yt-'+video, recordingId='recording:yt:'+video, title=item['title'],
                artist=', '.join(c['name'] for c in credits), artistId='artist:yt:'+(lead.get('id') or ''),
                album=(album or item.get('album') or {}).get('name',''),
                albumId=album_id,
                duration=item.get('duration_seconds') or 0,
                artworkUrl=picture(item) or image, sourceType='ytmusic',sourceLabel='YouTube Music',videoId=video)

def songs(items, **kw):
    return [s for item in items if (s:=song(item,**kw))]

def timed_cache(limit, seconds):
    def decorate(function):
        @functools.lru_cache(maxsize=limit)
        def cached(bucket, *args):
            return function(*args)

        @functools.wraps(function)
        def call(*args):
            return cached(int(time.monotonic() // seconds), *args)

        return call
    return decorate


@timed_cache(300, 300)
def search_category(query, category, limit):
    # Cache successful category responses independently. Exceptions are never cached.
    return yt().search(query, filter=category, limit=limit)


def search(query):
    limits = {'artists': 12, 'songs': 40, 'albums': 16}
    futures = {name: POOL.submit(copy_context().run, search_category, query, name, limit)
               for name, limit in limits.items()}
    done, _ = wait(futures.values(), timeout=10)
    rows = {}
    states = {}
    for name, future in futures.items():
        if future not in done:
            future.cancel()
            states[name] = 'unavailable'
            continue
        try:
            category_rows = future.result()
            if not isinstance(category_rows, list):
                raise ValueError('Invalid metadata category')
            rows[name] = [item for item in category_rows if isinstance(item, dict)]
            states[name] = 'ready' if rows[name] else 'empty'
        except Exception:
            states[name] = 'unavailable'
    if not rows:
        raise RuntimeError('YouTube Music metadata unavailable')
    return dict(artists=[dict(artist(i), sourceLabel='YouTube Music')
                         for i in rows.get('artists', []) if i.get('browseId')],
                albums=[dict(id='yt-'+item['browseId'], title=item['title'],
                             artist=', '.join(a['name'] for a in item.get('artists') or []),
                             year=item.get('year'), artworkUrl=picture(item),
                             sourceLabel='YouTube Music')
                        for item in rows.get('albums', []) if item.get('browseId') and item.get('title')],
                songs={'tracks': songs(rows.get('songs', []))},
                categoryStates=states)

ARTIST_CURSORS = {}
ARTIST_CURSORS_LOCK = threading.Lock()


def artist_cursor(key, section, body, continuation=None):
    token = secrets.token_urlsafe(18)
    now = time.monotonic()
    with ARTIST_CURSORS_LOCK:
        for old in list(ARTIST_CURSORS):
            if ARTIST_CURSORS[old][0] <= now or len(ARTIST_CURSORS) >= 512:
                del ARTIST_CURSORS[old]
        ARTIST_CURSORS[token] = (now + 1800, key, section, body, continuation)
    return token


def artist_album_rows(rows):
    return list({row['browseId']: dict(
        id='yt-'+row['browseId'], title=row['title'], year=row.get('year'),
        artworkUrl=picture(row), sourceLabel='YouTube Music')
        for row in rows if row.get('browseId') and row.get('title')}.values())


def artist_album_page(key, cursor):
    with ARTIST_CURSORS_LOCK:
        request = ARTIST_CURSORS.get(cursor)
    if not request or request[0] <= time.monotonic() or request[1] != key:
        return None
    _, _, section, body, continuation = request
    client = yt()
    if section == 'songs':
        if continuation:
            response = client._send_request('browse', {'continuation': continuation})
            contents = nav(response, CONTINUATION_ITEMS, True)
        else:
            response = client._send_request('browse', dict(body))
            contents = nav(response, [*TWO_COLUMN_RENDERER, 'secondaryContents', *SECTION,
                                      *CONTENT, 'musicPlaylistShelfRenderer', 'contents'], True)
        if not isinstance(contents, list):
            raise ValueError('Artist recordings page format unavailable')
        rows = songs(parse_playlist_items(contents))
        following = get_continuation_token(contents)
        if following == continuation or not rows:
            following = None
        return dict(section=section, items=rows, status='partial' if following else 'ready',
                    totalKnown=None, asOf=int(time.time()*1000),
                    nextCursor=artist_cursor(key, section, body, following) if following else None)
    response = client._send_request('browse', dict(body), continuation) if continuation else client._send_request('browse', dict(body))
    grid = nav(response, ['continuationContents', 'gridContinuation'], True) if continuation else nav(response, SINGLE_COLUMN_TAB + SECTION_LIST_ITEM + GRID, True)
    if not isinstance(grid, dict) or not isinstance(grid.get('items'), list):
        raise ValueError('Artist page format unavailable')
    rows = artist_album_rows(parse_albums(grid['items']))
    following = get_continuation_params(grid) if grid.get('continuations') else None
    status = 'ready'
    if following and (following == continuation or not rows):
        status = 'partial'
        following = None
    return dict(section=section, items=rows, status=status if not following else 'partial', totalKnown=None,
                asOf=int(time.time()*1000), nextCursor=artist_cursor(key, section, body, following) if following else None)


@timed_cache(100, 900)
def collection(kind,key):
    client=yt()
    if kind=='album':
        data=client.get_album(key)
        return dict(tracks=songs(data['tracks'],album={'name':data['title'], 'id':'yt-'+key},image=picture(data),album_credits=data.get('artists')),albums=[],artworkUrl=picture(data))
    data=client.get_artist(key)
    albums, coverage = [], []
    for group in ('albums','singles'):
        section=data.get(group) or {}
        albums.extend(artist_album_rows(section.get('results', [])))
        more = section.get('params') and section.get('browseId')
        cursor = artist_cursor(key, group, {'browseId': section['browseId'], 'params': section['params']}) if more else None
        coverage.append(dict(section=group, status='partial' if cursor else 'ready', nextCursor=cursor, totalKnown=None))
    song_section = data.get('songs') or {}
    song_browse_id = song_section.get('browseId')
    song_cursor = artist_cursor(key, 'songs', {'browseId': song_browse_id}) if song_browse_id else None
    coverage.append(dict(section='songs', status='partial' if song_cursor else 'ready' if song_section else 'empty',
                         nextCursor=song_cursor, totalKnown=None))
    similar = (data.get('related') or {}).get('results', [])
    return dict(albums=list({a['id']:a for a in albums}.values()), youtubeChannelId=data.get('channelId'),
                tracks=songs((data.get('songs') or {}).get('results', [])), artworkUrl=picture(data), coverage=coverage,
                relatedArtists=[dict(name=item['title'], id=item.get('browseId'))
                                for item in similar[:15] if item.get('title')])

@timed_cache(24, 900)
def discography(key, offset):
    directory = collection('artist', key)
    tracks = {}
    failures = 0
    with ThreadPoolExecutor(max_workers=8) as pool:
        futures = [pool.submit(collection,'album',album['id'][3:]) for album in directory['albums'][offset:offset+12]]
        for future in futures:
            try:
                for track in future.result()['tracks']:
                    if track.get('videoId'):
                        tracks.setdefault(track['videoId'],track)
            except Exception:
                failures += 1
    return dict(tracks=list(tracks.values()), failures=failures, next=offset+12 if offset+12<len(directory["albums"]) else None)

GENRE_NAMES = {
    'indie': ('indie & alternative', 'indie'), 'hip-hop': ('hip hop', 'hip-hop', 'rap'),
    'electronic': ('dance & electronic', 'electronic'), 'r&b': ('r&b & soul', 'r&b'),
    'pop': ('pop',), 'jazz': ('jazz',),
}

@functools.lru_cache(maxsize=4)
def genre_categories(refresh_bucket):
    groups = yt().get_mood_categories()
    return {item['title'].casefold(): item['params']
            for rows in groups.values() for item in rows if item.get('params')}

@functools.lru_cache(maxsize=4)
def explore(refresh_bucket):
    data = yt().get_explore()
    releases = [
        dict(id='yt-'+item['browseId'], title=item['title'], artworkUrl=picture(item),
             artist=', '.join(entry['name'] for entry in item.get('artists') or []),
             credits=[dict(id=entry.get('id'), name=entry['name']) for entry in item.get('artists') or [] if entry.get('name')])
        for item in data.get('new_releases', []) if item.get('browseId') and item.get('title')
    ]
    trending = data.get('trending') or {}
    tracks = songs([{**item, 'videoType': None} for item in trending.get('items', [])])
    return {'releases': releases, 'trending': tracks, 'artworkUrl': picture(trending)}


@functools.lru_cache(maxsize=32)
def browse(section, key, refresh_bucket):
    client = yt()
    if section == 'genre':
        categories = genre_categories(refresh_bucket)
        params = next((categories[name] for name in GENRE_NAMES[key] if name in categories), None)
        if not params:
            return {'playlists': []}
        try:
            listings = client.get_mood_playlists(params)
        except KeyError:
            # Some genre shelves now mix playlists with individual songs.
            page = client._send_request('browse', {'browseId': 'FEmusic_moods_and_genres_category', 'params': params})
            listings = []
            for shelf in nav(page, SINGLE_COLUMN_TAB + SECTION_LIST):
                cards = (nav(shelf, GRID_ITEMS, True) or nav(shelf, CAROUSEL_CONTENTS, True)
                         or nav(shelf, ['musicImmersiveCarouselShelfRenderer', 'contents'], True) or [])
                for card in cards:
                    if not (renderer := card.get('musicTwoRowItemRenderer')):
                        continue
                    try:
                        entry = parse_playlist(renderer)
                    except (KeyError, TypeError):
                        continue
                    browse_id = nav(renderer, ['title', 'runs', 0, 'navigationEndpoint', 'browseEndpoint', 'browseId'], True)
                    if browse_id and browse_id.startswith('VL'):
                        listings.append(entry)
    else:
        listings = client.get_charts(key).get('videos') or []
    playlists = []
    for item in listings[:8]:
        if len(playlists) == 3:
            break
        playlist_id = item.get('playlistId')
        if not playlist_id:
            continue
        try:
            playlist = client.get_playlist(playlist_id, limit=100 if section == 'charts' else 20)
        except (ValueError, requests.RequestException, KeyError):
            continue
        tracks = songs([{**track, 'videoType': None} for track in playlist.get('tracks', []) if track.get('videoId')])
        title = item.get('title') or playlist.get('title')
        if title and (tracks or section == 'charts'):
            playlists.append(dict(id=playlist_id, title=title, region=key if section == 'charts' else '',
                                  artworkUrl=picture(item) or picture(playlist), tracks=tracks))
    return {'playlists': playlists}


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
                fmt=audio_format(match[1],quality,int(time.time()//240))
                headers=dict(fmt.get('http_headers') or {})
                if self.headers.get('Range'):
                    headers['Range']=self.headers['Range']
                with network_usage.stream('audio', fmt['url'], headers=headers, timeout=20) as r:
                    if r.status_code not in (200,206,416):
                        return self.send_data(502,{'error':'Audio unavailable'})
                    self.send_response(r.status_code)
                    self.send_header('Content-Type','audio/mp4' if fmt['ext']=='m4a' else 'audio/webm')
                    self.send_header('Cache-Control','private, max-age=1800')
                    for key in ('Content-Length','Content-Range','Accept-Ranges'):
                        if key in r.headers: self.send_header(key,r.headers[key])
                    self.end_headers()
                    for chunk in r.iter_content(65536): self.wfile.write(chunk)
                return
            if path.path=='/api/audio-file':
                link=query.get('url',[''])[0]
                track_id = query.get('id',[''])[0]
                if not re.fullmatch(r'[0-9]{1,10}',track_id) or not albumaty_provider.source_url(link,audio=True):
                    return self.send_data(400,{'error':'Unsupported audio source'})
                if link not in [row['url'] for row in albumaty_provider.audio_sources(track_id, include_backup=urlsplit(link).hostname=='cdn1.esm3.com')]:
                    return self.send_data(404,{'error':'Audio source changed'})
                headers={'Range': self.headers['Range']} if self.headers.get('Range') else {}
                with network_usage.stream('audio', link, headers=headers, allow_redirects=False, timeout=20) as r:
                    if r.status_code not in (200,206):
                        return self.send_data(502,{'error':'Audio unavailable'})
                    size=r.headers.get('Content-Length','')
                    self.send_response(r.status_code)
                    for key in ('Content-Range','Accept-Ranges'):
                        if key in r.headers: self.send_header(key,r.headers[key])
                    self.send_header('Cache-Control','private, max-age=1800')
                    self.send_header('Content-Type','audio/mpeg')
                    if size.isdigit(): self.send_header('Content-Length',size)
                    self.end_headers()
                    for chunk in r.iter_content(65536): self.wfile.write(chunk)
                return
            all_songs=re.fullmatch(r'/api/global/songs/([\w-]{5,100})',path.path)
            if all_songs:
                offset = parameter(query, 'offset', 5, '0')
                if not re.fullmatch(r'[0-9]{1,5}', offset):
                    raise InvalidParameter('offset')
                return self.send_data(200, discography(all_songs[1], int(offset)))
            if path.path in ('/api/audius/artist','/api/audius/album'):
                key=parameter(query, 'q', 120)
                if path.path.endswith('/album') and not re.fullmatch('[a-zA-Z0-9]+',key):
                    return self.send_data(400,{'error':'Unknown album'})
                return self.send_data(200,providers.audius_collection(key,path.path.endswith('/artist')))
            mb=re.fullmatch(r'/api/mb/(artist|album)/([0-9a-f-]{36})',path.path)
            if mb:
                data=providers.metadata_album(mb[2]) if mb[1]=='album' else providers.metadata_releases(mb[2])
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
                return self.send_data(200, {'releases': providers.recent_artist_releases(ids)})
            if path.path == '/api/global/explore':
                return self.send_data(200, explore(int(time.time() // 900)))
            if path.path == '/api/global/browse':
                section = parameter(query, 'section', 8)
                key = parameter(query, 'key', 32)
                if (section == 'genre' and key in GENRE_NAMES) or (section == 'charts' and key in ('EG', 'ZZ')):
                    result = browse(section, key, int(time.time() // (900 if section == 'charts' else 3600)))
                    return self.send_data(200, result)
                return self.send_data(400, {'error': 'Unknown music collection'})
            if path.path=='/api/global/search':
                return self.send_data(200,search(parameter(query, 'q', 120)))
            match=re.fullmatch(r'/api/global/(artist|album)/([\w-]{5,100})',path.path)
            if match:
                cursor = parameter(query, 'cursor', 24, '')
                if cursor:
                    if match[1] != 'artist' or not re.fullmatch(r'[A-Za-z0-9_-]{24}', cursor):
                        raise InvalidParameter('cursor')
                    page = artist_album_page(match[2], cursor)
                    return self.send_data(200 if page is not None else 410, page or {'error': 'Artist page expired'})
                return self.send_data(200,collection(*match.groups()))
            if path.path == '/api/albumaty/search':
                return self.send_data(200,albumaty_provider.search(parameter(query, 'q', 120)))
            match = re.fullmatch(r'/api/albumaty/sources/([0-9]{1,10})',path.path)
            if match:
                return self.send_data(200,albumaty_provider.audio_sources(match[1]))
            match = re.fullmatch(r'/api/albumaty/(tracks|collections/artist|collections/album)/([0-9]{1,10})',path.path)
            if match:
                kind, key = match.groups()
                data = albumaty_provider.track(key) if kind == 'tracks' else albumaty_provider.collection(kind.split('/')[-1],key)
                return self.send_data(200,data)
            match = re.fullmatch(r'/api/albumaty/artwork/(?:(artist|album)/)?([0-9]{1,10})',path.path)
            if match:
                kind,key = match.groups()
                data = albumaty_provider.collection(kind,key) if kind else albumaty_provider.track(key)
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
if __name__=='__main__':
    ThreadingHTTPServer(('127.0.0.1',41735),Handler).serve_forever()

