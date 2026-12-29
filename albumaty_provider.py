"""Albumaty integration, adapted from Aymmora's MIT-licensed Worker parsers."""
from functools import lru_cache
import re
from time import monotonic
from urllib.parse import urljoin, urlsplit

from bs4 import BeautifulSoup
import network_usage
import requests

ORIGIN = 'https://www.albumaty.com'


def source_url(value, *, audio=False):
    url = urljoin(ORIGIN, value or '')
    parts = urlsplit(url)
    host = parts.hostname or ''
    albumaty = host == 'albumaty.com' or host.endswith('.albumaty.com')
    if parts.scheme != 'https' or parts.netloc != host:
        return None
    if audio:
        return url if (albumaty or host == 'cdn1.esm3.com') and parts.path.lower().endswith('.mp3') else None
    return url if albumaty else None


@lru_cache(maxsize=128)
def _page(origin, path, query, window):
    with network_usage.stream('metadata', origin + path, params={'q': query} if query else None,
                              allow_redirects=False, timeout=8) as response:
        if response.status_code == 404:
            raise LookupError(path)
        if response.status_code != 200:
            raise RuntimeError('Albumaty page unavailable')
        content = bytearray()
        for chunk in response.iter_content(32768):
            content.extend(chunk)
            if len(content) > 1024 * 1024:
                raise RuntimeError('Albumaty page exceeds size limit')
    return BeautifulSoup(bytes(content).decode('utf-8', errors='replace'), 'html.parser')


def page(path, query=None):
    return _page(ORIGIN, path, query, int(monotonic() // 240))


def link_id(link, kind):
    url = source_url(link.get('href'))
    match = re.fullmatch(r'/' + kind + r'/([0-9]{1,10})\.html', urlsplit(url).path) if url else None
    return match[1] if match else None


def meta(document, prop):
    return (document.select_one(f'meta[property="{prop}"]') or {}).get('content', '').strip()


def artwork(document, selector):
    img = document.select_one(selector)
    for value in (meta(document, 'og:image'), img.get('src') if img else ''):
        url = source_url(value)
        if url and urlsplit(url).path.startswith('/uploads/'):
            return url
    return None


def tracks(links, artist='', artist_id=None, cover=None):
    return list({id: dict(id=id, title=link.get_text(strip=True), artist=artist, artistId=artist_id,
                          artworkUrl=cover, sourceUrl=f'{ORIGIN}/song/{id}.html')
                 for link in links if (id := link_id(link, 'song')) and link.get_text(strip=True)}.values())


def search(query):
    doc = page('/search.php', query)
    if not doc.select_one('.search-block'):
        raise RuntimeError('Albumaty search markup unavailable')
    links = doc.select('.search-block li > a[href]')
    songs = tracks(links)
    artists = [dict(id=id, title=a.get_text(strip=True), artistId='artist:albumaty:'+id,
                    externalIds={'albumaty':id}) for a in links if (id := link_id(a,'singer'))]
    albums = [dict(id=id, title=a.get_text(strip=True)) for a in links if (id := link_id(a,'album'))]
    return dict(total=len(songs), tracks=songs, collections=dict(artists=artists, albums=albums))


def collection(kind, id):
    artist_page = kind == 'artist'
    doc = page(f'/{ "singer" if artist_page else "album" }/{id}.html')
    cover = artwork(doc, '.artist-card img[src]' if artist_page else '.single-album img[src]')
    if artist_page:
        heading = doc.select_one('.artist-card h1')
        artist = heading.get_text(strip=True) if heading else ''
        artist_id = id
    else:
        artist_id, artist = next(((key,a.get_text(strip=True)) for a in doc.select('.breadcrumb a[href], .single-album p > a[href], .single-album h2 > a[href]')
                                  if (key := link_id(a,'singer'))), (None,''))
    albums = {}
    if artist_page:
        for a in doc.select('.singer-albums li > a[href]'):
            key = link_id(a,'album')
            if not key:
                continue
            img, year = a.select_one('img'), a.select_one('small')
            title = ' '.join(a.find_all(string=True, recursive=False)).strip().removeprefix('ألبوم ')
            url = source_url(img.get('src')) if img else None
            albums[key] = dict(id=key,title=title or (img.get('alt','') if img else ''),
                               year=year.get_text(strip=True) if year else None,artworkUrl=url)
    songs = tracks(doc.select('.singer-songs li > a[href]' if artist_page else '.single-album li > a[href]'),artist,artist_id,cover)
    return dict(tracks=songs,albums=list(albums.values()),artworkUrl=cover)


def track(id):
    doc = page(f'/song/{id}.html')
    url = next((url for node in doc.select('audio[src], audio source[src]') if (url := source_url(node['src'],audio=True))),None)
    links = doc.select('.breadcrumb a[href]')
    ids = {kind: next((value for a in links if (value := link_id(a,kind))),None) for kind in ('album','singer')}
    duration = doc.select_one('meta[itemprop="duration"]')
    match = re.fullmatch(r'PT(?:(\d+)M)?(\d+)S', duration.get('content','') if duration else '')
    seconds = int(match[1] or 0)*60 + int(match[2]) if match else None
    return dict(id=id,duration=seconds,title=meta(doc,'og:audio:title'),artist=meta(doc,'og:audio:artist'),album=meta(doc,'og:audio:album'),
                artistId=ids['singer'],albumId=ids['album'],url=url,artworkUrl=artwork(doc,'.singerblock img[src]'),
                source='Esm3' if url and urlsplit(url).hostname=='cdn1.esm3.com' else 'Albumaty')

def audio_sources(id, *, include_backup=True):
    """Use the explicit recording links published in Aymmora's recordings.rs."""
    primary = track(id)
    sources = [dict(url=primary['url'], label=primary['source'])] if primary['url'] else []
    backup_id = {'4063': '2639', '16938': '277916'}.get(id)
    if not include_backup or not backup_id:
        return sources
    try:
        doc = _page('https://www.esm3.com', f'/song-{backup_id}.html', None, int(monotonic() // 240))
    except (LookupError, RuntimeError, requests.RequestException):
        return sources
    title = meta(doc, 'og:title').removesuffix('MP3').strip().removeprefix('تحميل اغنية ')
    name, _, artist = title.rpartition(' - ')

    def match_key(value):
        return re.sub(r'[^\w]', '', value.translate(str.maketrans('أإآىة', 'ااايه')).casefold())

    expected_artist = 'شيرين عبد الوهاب' if id == '16938' and primary['artist'] == 'شيرين' else primary['artist']
    if not name or match_key(name) != match_key(primary['title']) or match_key(artist) != match_key(expected_artist):
        return sources
    element = doc.select_one('audio[src]')
    url = source_url(element['src'],audio=True) if element else None
    if url and urlsplit(url).hostname == 'cdn1.esm3.com' and urlsplit(url).path.startswith('/music/'):
        sources.append(dict(url=url,label='Esm3'))
    return sources
