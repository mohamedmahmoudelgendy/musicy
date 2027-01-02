"""Record YouTube Music's declared channel ID for each seeded artist."""
from concurrent.futures import ThreadPoolExecutor, as_completed
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import catalog_service

path = Path(__file__).resolve().parents[1] / 'app' / 'metadata-seed.json'
data = json.loads(path.read_text(encoding='utf-8'))


def verify(directory):
    artist = directory['catalogArtist']
    channel = catalog_service.yt().get_artist(artist['id'][3:]).get('channelId')
    return directory, channel


with ThreadPoolExecutor(max_workers=3) as pool:
    jobs = [pool.submit(verify, row) for row in data['directories'].values()
            if not row['catalogArtist'].get('youtubeChannelId')]
    for count, future in enumerate(as_completed(jobs), 1):
        try:
            directory, channel = future.result()
            if channel and channel.startswith('UC') and len(channel) == 24:
                directory['catalogArtist']['youtubeChannelId'] = channel
        except Exception:
            pass
        if count % 20 == 0 or count == len(jobs):
            path.write_text(json.dumps(data, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
