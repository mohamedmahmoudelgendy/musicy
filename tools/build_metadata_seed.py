"""Build a bounded metadata-only seed from YouTube Music browse responses.

Run manually. Never requests audio or downloads artwork.
"""
import json
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import catalog_service as catalog

ARTISTS = [
    'عمرو دياب', 'تامر عاشور', 'رامي صبري', 'رامي جمال', 'شيرين عبد الوهاب',
    'أصالة نصري', 'إليسا', 'أنغام', 'محمد حماقي', 'تامر حسني', 'بهاء سلطان',
    'حماقي', 'ويجز', 'مسلم', 'عصام صاصا', 'أحمد شيبة', 'حسين الجسمي',
    'نانسي عجرم', 'هيفاء وهبي', 'جورج وسوف', 'فيروز', 'أم كلثوم',
    'محمد عبد الوهاب', 'عبد الحليم حافظ', 'Taylor Swift', 'The Weeknd',
    'Adele', 'Billie Eilish', 'Drake', 'Ed Sheeran', 'Bruno Mars',
    'Michael Jackson', 'Coldplay', 'Shakira', 'Justin Bieber', 'Beyoncé',
]


def fetch(name, album_limit=8):
    client = catalog.yt()
    matches = client.search(name, filter='artists', limit=3)
    if not matches or not matches[0].get('browseId'):
        raise ValueError('No artist')
    row = matches[0]
    artist = dict(catalog.artist(row), sourceLabel='YouTube Music', aliases=[name])
    key = row['browseId']
    data = catalog.collection('artist', key)
    albums = [dict(album, artist=artist['title'], artistId=artist['artistId']) for album in data['albums']]
    tracks = list(data['tracks'])
    # Fetch a small initial set of releases. Further pages remain lazy.
    for album in albums[:album_limit]:
        try:
            tracks.extend(catalog.collection('album', album['id'][3:])['tracks'])
        except Exception:
            pass
    unique = {track['id']: track for track in tracks}
    return dict(catalogArtist=artist, albums=albums, tracks=list(unique.values()),
                artworkUrl=data.get('artworkUrl'), fetchedAt=0)


if __name__ == '__main__':
    directories = {}
    with ThreadPoolExecutor(max_workers=3) as pool:
        futures = {pool.submit(fetch, name): name for name in ARTISTS}
        for future in as_completed(futures):
            try:
                directory = future.result()
                directories[directory['catalogArtist']['artistId']] = directory
                print(f"{futures[future]}: {len(directory['tracks'])} tracks", flush=True)
            except Exception as error:
                print(f"{futures[future]}: {type(error).__name__}", flush=True)
    if not directories:
        raise SystemExit('No metadata returned; seed unchanged')
    output = Path(__file__).resolve().parents[1] / 'app' / 'metadata-seed.json'
    output.write_text(json.dumps({'version': 1, 'directories': directories}, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
