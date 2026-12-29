"""Optional metadata and playback providers for the local player."""
import re
import functools
import os
import time
import threading
from datetime import date, timedelta
from urllib.parse import urlsplit
import requests
import network_usage

_mb_lock = threading.Lock()
_mb_last = 0.0


def mb_get(path, params):
    return _mb_get(path, params, int(time.monotonic() // 900))


@functools.lru_cache(maxsize=256)
def _mb_get(path, params, bucket):
    global _mb_last
    with _mb_lock:
        time.sleep(max(0, _mb_last + 1.05 - time.monotonic()))
        _mb_last = time.monotonic()
        response = network_usage.get('metadata', 'https://musicbrainz.org/ws/2/' + path,
            params=dict(params, fmt='json'), timeout=5,
            headers={'User-Agent': 'AlphaMusic/15 (https://github.com/mohamedmahmoudelgendy/musicy)'})
        response.raise_for_status()
        return response.json()


def identity(resource):
    if not resource.startswith(('https://open.spotify.com/artist/', 'https://www.youtube.com/channel/')):
        return {}
    data = mb_get('url', (('resource', resource), ('inc', 'artist-rels')))
    ids = {r['artist']['id'] for r in data.get('relations', []) if r.get('artist')}
    if len(ids) != 1:
        return {}
    artist = mb_get('artist/' + ids.pop(), (('inc', 'aliases+url-rels'),))
    links = [r['url']['resource'] for r in artist.get('relations', []) if 'url' in r]
    return dict(mbid=artist['id'], aliases=[artist['name'], *[a['name'] for a in artist['aliases']]],
                youtube=next((url.split('/channel/')[1].strip('/') for url in links if 'youtube.com/channel/' in url), None))


def jamendo_download_url(track):
    url = track.get('audiodownload')
    if track.get('audiodownload_allowed') is not True or not isinstance(url, str):
        return None
    try:
        parsed = urlsplit(url)
        host = parsed.hostname or ''
        if (parsed.scheme == 'https' and (host == 'jamendo.com' or host.endswith('.jamendo.com'))
                and not parsed.username and not parsed.password and parsed.port in (None, 443)
                and parsed.path and not parsed.fragment and url != track.get('audio')):
            return url
    except ValueError:
        pass
    return None


SMART_DOWNLOAD_LICENSE = 'https://creativecommons.org/publicdomain/zero/1.0/'


def jamendo_candidates(title, artist):
    if not os.getenv('JAMENDO_CLIENT_ID'):
        return []
    response = network_usage.get('metadata', 'https://api.jamendo.com/v3.0/tracks/',
        params={'client_id': os.environ['JAMENDO_CLIENT_ID'], 'artist_name': artist,
                'namesearch': title, 'limit': 10, 'format': 'json'}, timeout=5)
    response.raise_for_status()
    rows = []
    for track in response.json()['results']:
        download_url = jamendo_download_url(track)
        size = track.get('audiodownload_size')
        provider_id = str(track.get('id', ''))
        license_url = track.get('license_ccurl')
        permission = SMART_DOWNLOAD_LICENSE if license_url in (
            SMART_DOWNLOAD_LICENSE, SMART_DOWNLOAD_LICENSE.replace('https:', 'http:', 1)) else None
        rows.append(dict(title=track['name'], artist=track['artist_name'], label='Jamendo',
            album=track.get('album_name'), duration=track.get('duration'), url=track.get('audio'),
            downloadable=bool(download_url), downloadUrl=download_url, permission=permission,
            providerId=provider_id if provider_id.isascii() and provider_id.isdigit() else None,
            downloadBytes=size if type(size) is int and 0 < size < 2**53 else None))
    return rows


@functools.lru_cache(maxsize=128)
def candidates(provider, title, artist):
    query = artist + ' ' + title
    if provider == 'audius':
        r = network_usage.get('metadata', 'https://api.audius.co/v1/tracks/search', params={'query':query,'limit':12}, timeout=5)
        r.raise_for_status()
        return [dict(title=t['title'],artist=t['user']['name'],label='Audius',
                 url='https://api.audius.co/v1/tracks/'+t['id']+'/stream', downloadable=False)
                for t in r.json()['data'] if not t.get('is_stream_gated') and t.get('is_streamable',True)]
    if provider == 'jamendo':
        return jamendo_candidates(title, artist)
    if provider == 'soundcloud' and os.getenv('SOUNDCLOUD_ACCESS_TOKEN'):
        headers={'Authorization':'OAuth '+os.environ['SOUNDCLOUD_ACCESS_TOKEN']}
        r=network_usage.get('metadata', 'https://api.soundcloud.com/tracks',params={'q':query,'access':'playable','limit':8},headers=headers,timeout=5)
        r.raise_for_status()
        rows=r.json()
        results=[]
        for t in rows.get('collection',[]) if isinstance(rows,dict) else rows:
            if t.get('access')!='playable' or t['user']['username'].casefold()!=artist.casefold() or not t.get('stream_url'):
                continue
            streams=network_usage.get('metadata', t['stream_url'],headers=headers,timeout=5).json()
            url=streams.get('http_mp3_128_url')
            if url:
                results.append(dict(title=t['title'],artist=artist,label='SoundCloud',url=url,downloadable=False))
        return results
    return []
def recent_artist_releases(ids):
    today = date.today()
    start = today - timedelta(days=30)
    groups = []
    received_page = False
    failure = None
    for artist_id in ids:
        for offset in range(0, 300, 100):
            params = (('artist', artist_id), ('limit', 100), ('inc', 'artist-credits'))
            if offset:
                params += (('offset', offset),)
            try:
                page = mb_get('release-group', params)
            except requests.RequestException as error:
                failure = error
                break
            received_page = True
            rows = page.get('release-groups', [])
            groups.extend(rows)
            if not rows or offset + len(rows) >= page.get('release-group-count', 0):
                break
    if not received_page and failure is not None:
        raise failure
    releases = []
    for group in {item['id']: item for item in groups}.values():
        if (group.get('primary-type') or '').lower() not in ('album', 'single', 'ep'):
            continue
        released = group.get('first-release-date') or ''
        if not re.fullmatch(r'\d{4}-\d{2}-\d{2}', released) or not str(start) <= released <= str(today):
            continue
        credits = [dict(id=credit['artist']['id'], name=credit['name'])
                   for credit in group.get('artist-credit', []) if credit.get('artist', {}).get('id') and credit.get('name')]
        if not any(credit['id'] in ids for credit in credits):
            continue
        releases.append(dict(id='mb-'+group['id'], title=group['title'], credits=credits,
                             artist=', '.join(credit['name'] for credit in credits), released=released))
    return sorted(releases, key=lambda item: item['released'], reverse=True)


def metadata_releases(mbid):
    albums = []
    offset = 0
    while True:
        page = mb_get('release-group', (('artist',mbid),('limit',100),('offset',offset)))
        rows = page['release-groups']
        for row in rows:
            albums.append(dict(id='mb-'+row['id'],title=row['title'],year=row.get('first-release-date','')[:4],
                               edition=row.get('disambiguation','')))
        offset += len(rows)
        if not rows or offset >= page['release-group-count']:
            return dict(albums=albums, tracks=[])


def metadata_album(group):
    editions = mb_get('release', (('release-group',group),('limit',100)))
    rows = editions.get('releases',[])
    if not rows:
        return dict(albums=[],tracks=[])
    release = min(rows,key=lambda r:(r.get('status')!='Official',r.get('date') or '9999'))
    release = mb_get('release/'+release['id'], (('inc','recordings+artist-credits'),))
    tracks=[]
    for medium in release['media']:
        for row in medium['tracks']:
            rec=row['recording']
            tracks.append(dict(id='musicbrainz-'+rec['id'],title=row['title'],album=release['title'],
                artist=''.join(a['name']+a.get('joinphrase','') for a in rec.get('artist-credit',release['artist-credit'])),
                duration=(row.get('length') or 0)/1000,sourceLabel='MusicBrainz',sourceType='mbcatalog'))
    return dict(albums=[],tracks=tracks)
@functools.lru_cache(maxsize=96)
def audius_collection(key, artist):
    base='https://api.audius.co/v1/'
    def rows(path, **params):
        r=network_usage.get('metadata', base+path,params=params,timeout=4)
        r.raise_for_status()
        return r.json()['data']
    if artist:
        users=[u for u in rows('users/search',query=key,limit=10) if u['name'].casefold()==key.casefold() and u.get('is_verified')]
        if len(users)!=1: return dict(tracks=[],albums=[])
        path='users/'+users[0]['id']+'/albums'
    else:
        path='playlists/'+key+'/tracks'
    items=[]
    while True:
        page=rows(path,limit=50,offset=len(items))
        items.extend(page)
        if len(page)<50: break
    if artist:
        return dict(tracks=[],albums=[dict(id='au-'+a['id'],title=a['playlist_name'],year=(a.get('release_date') or '')[:4]) for a in items])
    return dict(albums=[],tracks=[dict(id='au-'+t['id'],title=t['title'],artist=t['user']['name'],sourceType='audius',
        sourceLabel='Audius',duration=t.get('duration'),playable=not t.get('is_stream_gated')) for t in items])
def find_artist(query):
    escaped=re.sub(r'([^\w\s])',r'\\\1',query)
    page=mb_get('artist', (('query','artist:"'+escaped+'" OR alias:"'+escaped+'"'),('limit',5)))
    return [dict(id='mb-'+a['id'],artistId='artist:mb:'+a['id'],title=a['name'],
                 aliases=[v['name'] for v in a.get('aliases',[])],externalIds={'musicbrainz':a['id']},
                 sourceLabel='MusicBrainz') for a in page.get('artists',[]) if int(a.get('score',0))>=92]
