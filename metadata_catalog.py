"""Persistent, metadata-only YouTube Music catalog. User media lives elsewhere."""
import json
import hashlib
import os
from pathlib import Path
import re
import sqlite3
import threading
import time
import unicodedata
from urllib.parse import urlsplit

_path = None
_seed = None
_seed_digest = None
_lock = threading.RLock()
MAX_ENTITIES = 50000
MAX_BATCH = 1500
YT_ID = re.compile(r'^yt-[A-Za-z0-9_-]{5,100}$')


def configure(path, seed):
    global _path, _seed, _seed_digest
    _path, _seed = Path(path), Path(seed)
    _seed_digest = None


def key(value):
    value = unicodedata.normalize('NFKD', str(value or '')).casefold()
    value = ''.join(c for c in value if not unicodedata.combining(c))
    return ' '.join(re.sub(r'[^\w]+', ' ', value.translate(str.maketrans('أإآىة', 'ااايه'))).split())


def connect():
    global _path, _seed
    if _path is None:
        _path = Path(os.environ.get('MUSICY_DATA_DIR', Path.home() / '.musicy')) / 'metadata-v1.sqlite3'
        _seed = Path(__file__).parent / 'app' / 'metadata-seed.json'
    _path.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(_path, timeout=10)
    db.execute('PRAGMA foreign_keys=ON')
    db.executescript("""
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE IF NOT EXISTS entities (
        kind TEXT NOT NULL, id TEXT NOT NULL, payload TEXT NOT NULL, updated INTEGER NOT NULL,
        PRIMARY KEY(kind,id));
      CREATE TABLE IF NOT EXISTS links (
        parent TEXT NOT NULL, kind TEXT NOT NULL, child TEXT NOT NULL,
        PRIMARY KEY(parent,kind,child));
      CREATE VIRTUAL TABLE IF NOT EXISTS entity_search USING fts5(
        kind UNINDEXED, id UNINDEXED, title, aliases, context, tokenize='unicode61');
    """)
    return db


def clean(kind, row):
    if not isinstance(row, dict) or not YT_ID.fullmatch(str(row.get('id', ''))):
        return None
    if kind == 'track' and not re.fullmatch(r'yt-[A-Za-z0-9_-]{11}', row['id']):
        return None
    title = row.get('title')
    if not isinstance(title, str) or not title.strip() or len(title) > 500:
        return None
    fields = ('id', 'title', 'artist', 'artistId', 'album', 'albumId', 'duration',
              'recordingId', 'videoId', 'artworkUrl', 'year', 'youtubeChannelId')
    result = {field: row[field] for field in fields if isinstance(row.get(field), (str, int, float))}
    aliases = row.get('aliases') if isinstance(row.get('aliases'), list) else []
    result['aliases'] = [a[:500] for a in aliases[:16] if isinstance(a, str)]
    if 'artworkUrl' in result:
        try:
            url = urlsplit(result['artworkUrl'])
            if (url.scheme != 'https' or url.netloc != url.hostname or len(result['artworkUrl']) > 1024
                    or not re.fullmatch(r'i\d*\.ytimg\.com|yt3\.(?:ggpht|googleusercontent)\.com|lh\d+\.googleusercontent\.com', url.hostname or '')):
                result.pop('artworkUrl')
        except (ValueError, TypeError):
            result.pop('artworkUrl')
    result['sourceLabel'] = 'YouTube Music'
    if kind == 'artist':
        raw = row['id'][3:]
        if not re.fullmatch(r'UC[A-Za-z0-9_-]{22}', raw):
            return None
        result['artistId'] = 'artist:yt:' + raw
        result['externalIds'] = {'youtube': raw}
        if not re.fullmatch(r'UC[A-Za-z0-9_-]{22}', str(result.get('youtubeChannelId', ''))):
            result.pop('youtubeChannelId', None)
    if kind == 'track':
        result['sourceType'] = 'ytmusic'
        result['videoId'] = row['id'][3:]
        result['recordingId'] = 'recording:yt:' + row['id'][3:]
    return result


def put(db, kind, row, parent=None, seed=False):
    value = clean(kind, row)
    if not value:
        return
    id = value['id']
    old = db.execute('SELECT rowid,payload FROM entities WHERE kind=? AND id=?', (kind, id)).fetchone()
    if old:
        previous = json.loads(old[1])
        incoming = value
        value = {**previous, **{k: v for k, v in incoming.items() if v not in ('', None, 0, [])}}
        if seed:
            value = {**value, **{k: v for k, v in previous.items() if v not in ('', None, 0, [])}}
        value['aliases'] = list(dict.fromkeys(previous.get('aliases', []) + incoming.get('aliases', [])))[:16]
    elif db.execute('SELECT count(*) FROM entities').fetchone()[0] >= MAX_ENTITIES:
        return
    if old:
        rowid = old[0]
        db.execute('UPDATE entities SET payload=?,updated=? WHERE rowid=?',
                   (json.dumps(value, ensure_ascii=False), int(time.time()), rowid))
        db.execute('DELETE FROM entity_search WHERE rowid=?', (rowid,))
    else:
        rowid = db.execute('INSERT INTO entities VALUES (?,?,?,?)',
                           (kind, id, json.dumps(value, ensure_ascii=False), int(time.time()))).lastrowid
    db.execute('INSERT INTO entity_search(rowid,kind,id,title,aliases,context) VALUES (?,?,?,?,?,?)',
               (rowid, kind, id, key(value['title']), key(' '.join(value.get('aliases', []))),
                key(' '.join(str(value.get(k, '')) for k in ('artist', 'album')))))
    if parent and isinstance(parent, str) and len(parent) <= 120:
        db.execute('INSERT OR IGNORE INTO links VALUES (?,?,?)', (parent, kind, id))


def ingest(db, data, seed=False):
    for directory in list(data.get('directories', {}).values())[:MAX_BATCH]:
        artist = directory.get('catalogArtist') or {}
        put(db, 'artist', artist, seed=seed)
        parent = artist.get('id')
        for album in directory.get('albums', [])[:MAX_BATCH]:
            put(db, 'album', album, parent, seed=seed)
        for track in directory.get('tracks', [])[:MAX_BATCH]:
            put(db, 'track', track, parent, seed=seed)
    for kind, field in [('artist', 'artists'), ('album', 'albums'), ('track', 'tracks')]:
        for row in data.get(field, [])[:MAX_BATCH]:
            if kind != 'artist':
                artist_id = re.fullmatch(r'artist:yt:(UC[A-Za-z0-9_-]{22})', str(row.get('artistId', '')))
                if artist_id and row.get('artist'):
                    existing = db.execute('SELECT 1 FROM entities WHERE kind=? AND id=?',
                                          ('artist', 'yt-' + artist_id[1])).fetchone()
                    if not existing:
                        put(db, 'artist', {'id': 'yt-' + artist_id[1], 'title': row['artist']}, seed=seed)
            put(db, kind, row, row.get('artistId') if kind != 'artist' else None, seed=seed)


def open_ready():
    global _seed_digest
    db = connect()
    if _seed and _seed.is_file() and _seed_digest is None:
        _seed_digest = hashlib.sha256(_seed.read_bytes()).hexdigest()
    stored = db.execute("SELECT value FROM settings WHERE key='seed-digest'").fetchone()
    if _seed_digest and (not stored or stored[0] != _seed_digest):
        try:
            if _seed and _seed.is_file():
                with _lock, db:
                    ingest(db, json.loads(_seed.read_text(encoding='utf-8')), seed=True)
                    db.execute("INSERT OR REPLACE INTO settings VALUES ('seed-digest',?)", (_seed_digest,))
        except Exception:
            db.close()
            raise
    return db


def save(data):
    if not isinstance(data, dict) or set(data) - {'directories', 'artists', 'albums', 'tracks'}:
        raise ValueError('Invalid metadata')
    with _lock, open_ready() as db:
        ingest(db, data)
    db.close()


def snapshot():
    with _lock, open_ready() as db:
        rows = db.execute('SELECT kind,id,payload FROM entities').fetchall()
        links = db.execute('SELECT parent,kind,child FROM links').fetchall()
    db.close()
    entities = {(kind, id): json.loads(payload) for kind, id, payload in rows}
    directories = {}
    for (kind, id), artist in entities.items():
        if kind == 'artist':
            directories[artist['artistId']] = dict(catalogArtist=artist, albums=[], tracks=[], fetchedAt=0)
    for parent, kind, child in links:
        entity = entities.get((kind, child))
        if not entity or kind not in ('album', 'track'):
            continue
        artist_id = parent if parent.startswith('artist:') else 'artist:yt:' + parent.removeprefix('yt-')
        directory = directories.get(artist_id)
        if directory:
            directory['albums' if kind == 'album' else 'tracks'].append(entity)
    linked = {(kind, row['id']) for directory in directories.values()
              for kind, field in [('album', 'albums'), ('track', 'tracks')] for row in directory[field]}
    return {'artists': [d['catalogArtist'] for d in directories.values()],
            'directories': directories, 'global': [],
            'looseAlbums': [row for (kind, id), row in entities.items() if kind == 'album' and (kind, id) not in linked],
            'looseTracks': [row for (kind, id), row in entities.items() if kind == 'track' and (kind, id) not in linked]}


def search_ids(query, limit=100):
    tokens = key(query).split()[:16]
    if not tokens:
        return []
    expression = ' AND '.join('"' + token.replace('"', '""') + '"*' for token in tokens)
    with _lock, open_ready() as db:
        rows = db.execute('SELECT kind,id FROM entity_search WHERE entity_search MATCH ? '
                          'ORDER BY bm25(entity_search,0,0,6,4,2) LIMIT ?',
                          (expression, min(200, max(1, limit)))).fetchall()
    db.close()
    return rows
