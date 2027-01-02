"""Catalog metadata and collection assembly shared by the local HTTP hosts."""
import functools
import re
import secrets
import threading
import time
from concurrent.futures import ThreadPoolExecutor, wait
from contextvars import copy_context
from functools import partial
from urllib.parse import parse_qs, urlsplit

import albumaty_provider
import providers
import requests
from ytmusicapi import YTMusic
from ytmusicapi.navigation import CAROUSEL_CONTENTS, GRID_ITEMS, SECTION_LIST, SINGLE_COLUMN_TAB, nav
from ytmusicapi.parsers.browsing import parse_playlist
from ytmusicapi.parsers.library import parse_albums
from ytmusicapi.navigation import GRID, SECTION_LIST_ITEM
from ytmusicapi.continuations import CONTINUATION_ITEMS, get_continuation_params, get_continuation_token
from ytmusicapi.navigation import CONTENT, SECTION, TWO_COLUMN_RENDERER
from ytmusicapi.parsers.playlists import parse_playlist_items


POOL = ThreadPoolExecutor(max_workers=6)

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
                             artistId=('artist:yt:' + item['artists'][0]['id']) if item.get('artists') and item['artists'][0].get('id') else '',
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


def musicbrainz_collection(kind, key):
    return providers.metadata_album(key) if kind == 'album' else providers.metadata_releases(key)


def youtube_artist_releases(ids, refresh=False):
    releases = []
    for key in ids[:3]:
        try:
            directory = (collection.__wrapped__ if refresh else collection)('artist', key)
            for album in directory['albums'][:4]:
                releases.append(dict(album, credits=[{'id': key}]))
        except Exception:
            continue
    return {'releases': releases}


def recent_artist_releases(ids):
    return {'releases': providers.recent_artist_releases(ids)}


def albumaty_item(kind, key):
    return albumaty_provider.collection(kind, key) if kind else albumaty_provider.track(key)
