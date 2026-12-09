"""Alpha Music local web player. Bind only to the loopback interface."""
import albumaty_provider
import providers
import functools
import json
import re
from concurrent.futures import ThreadPoolExecutor
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit, parse_qs
import sys

if sys.platform != 'android':
    import truststore
    truststore.inject_into_ssl()
import requests
from ytmusicapi import YTMusic
from yt_dlp import YoutubeDL
import time

ROOT = Path(__file__).resolve().parent
POOL = ThreadPoolExecutor(max_workers=6)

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
    return YTMusic(language='en')

def picture(item):
    images = item.get('thumbnails') or []
    return images[-1]['url'] if images else ''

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
    return dict(id='yt-'+video, recordingId='recording:yt:'+video, title=item['title'],
                artist=', '.join(c['name'] for c in credits), artistId='artist:yt:'+(lead.get('id') or ''),
                album=(album or item.get('album') or {}).get('name',''), duration=item.get('duration_seconds') or 0,
                artworkUrl=picture(item) or image, sourceType='ytmusic',sourceLabel='YouTube Music',videoId=video)

def songs(items, **kw):
    return [s for item in items if (s:=song(item,**kw))]

@functools.lru_cache(maxsize=180)
def search(query):
    a = POOL.submit(lambda: yt().search(query,filter='artists',limit=6))
    t = POOL.submit(lambda: yt().search(query,filter='songs',limit=28))
    return dict(artists=[artist(i) for i in a.result() if i.get('browseId')],albums=[],songs={'tracks':songs(t.result())})

@functools.lru_cache(maxsize=100)
def collection(kind,key):
    client=yt()
    if kind=='album':
        data=client.get_album(key)
        return dict(tracks=songs(data['tracks'],album={'name':data['title']},image=picture(data),album_credits=data.get('artists')),albums=[],artworkUrl=picture(data))
    data=client.get_artist(key)
    albums=[]
    for group in ('albums','singles'):
        section=data.get(group) or {}
        rows=section.get('results',[])
        if section.get('params') and section.get('browseId'):
            rows=client.get_artist_albums(section['browseId'],section['params'],limit=None)
        albums.extend(dict(id='yt-'+i['browseId'],title=i['title'],year=i.get('year'),artworkUrl=picture(i))
                      for i in rows if i.get('browseId'))
    return dict(albums=list({a['id']:a for a in albums}.values()),tracks=songs((data.get('songs') or {}).get('results',[])),artworkUrl=picture(data))

@functools.lru_cache(maxsize=24)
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

class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, web_directory=None, **kwargs):
        self.on_android = web_directory is not None
        super().__init__(*args, directory=str(web_directory or ROOT / 'app'), **kwargs)
    def send_data(self,code,data,mime='application/json'):
        body=data if isinstance(data,bytes) else json.dumps(data,ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header('Content-Type',mime)
        self.send_header('Content-Length',str(len(body)))
        self.end_headers()
        self.wfile.write(body)
    def end_headers(self):
        if not urlsplit(self.path).path.startswith('/api/'):
            self.send_header('Cache-Control','no-cache')
        super().end_headers()

    def do_GET(self):
        if self.on_android and (self.headers.get('Host') != '127.0.0.1:41735'
                                or self.headers.get('Sec-Fetch-Site') == 'cross-site'):
            return self.send_data(403, {'error': 'Local app origin required'})
        path=urlsplit(self.path)
        if not path.path.startswith('/api/'):
            return super().do_GET()
        query=parse_qs(path.query)
        try:
            match=re.fullmatch(r'/api/youtube-audio/([A-Za-z0-9_-]{11})',path.path)
            if match:
                quality=query.get('quality',['normal'])[0]
                if quality not in ('low','normal','high'):
                    return self.send_data(400,{'error':'Unknown quality'})
                fmt=audio_format(match[1],quality,int(time.time()//240))
                headers=dict(fmt.get('http_headers') or {})
                if self.headers.get('Range'):
                    headers['Range']=self.headers['Range']
                with requests.get(fmt['url'],headers=headers,stream=True,timeout=20) as r:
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
                with requests.get(link,headers=headers,stream=True,allow_redirects=False,timeout=20) as r:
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
                return self.send_data(200,discography(all_songs[1],max(0,int(query.get("offset",["0"])[0]))))
            if path.path in ('/api/audius/artist','/api/audius/album'):
                key=query['q'][0][:120]
                if path.path.endswith('/album') and not re.fullmatch('[a-zA-Z0-9]+',key):
                    return self.send_data(400,{'error':'Unknown album'})
                return self.send_data(200,providers.audius_collection(key,path.path.endswith('/artist')))
            mb=re.fullmatch(r'/api/mb/(artist|album)/([0-9a-f-]{36})',path.path)
            if mb:
                data=providers.metadata_album(mb[2]) if mb[1]=='album' else providers.metadata_releases(mb[2])
                return self.send_data(200,data)
            if path.path == '/api/artist-aliases':
                return self.send_data(200,providers.find_artist(query['q'][0][:120]))
            if path.path == '/api/identity':
                return self.send_data(200, providers.identity(query.get('resource',[''])[0]))
            if path.path == '/api/candidates':
                return self.send_data(200, providers.candidates(query['provider'][0],query['title'][0][:160],query['artist'][0][:160]))
            if path.path=='/api/global/search':
                return self.send_data(200,search(query['q'][0][:120]))
            match=re.fullmatch(r'/api/global/(artist|album)/([\w-]{5,100})',path.path)
            if match:
                return self.send_data(200,collection(*match.groups()))
            if path.path == '/api/albumaty/search':
                return self.send_data(200,albumaty_provider.search(query.get('q',[''])[0][:120]))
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
                if data['artworkUrl']:
                    self.send_response(302)
                    self.send_header('Location',data['artworkUrl'])
                    self.end_headers()
                    return
            return self.send_data(404,{'error':'Local guest mode'})
        except (BrokenPipeError,ConnectionResetError,ConnectionAbortedError):
            pass
        except LookupError:
            self.send_data(404,{'error':'Catalog item not found'})
        except Exception as e:
            print(type(e).__name__,flush=True)
            self.send_data(503,{'error':'Catalog temporarily unavailable'})
if __name__=='__main__':
    ThreadingHTTPServer(('127.0.0.1',41735),Handler).serve_forever()

