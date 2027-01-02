"""Append additional YouTube Music artist metadata to the bundled seed."""
from concurrent.futures import ThreadPoolExecutor, as_completed
import json
from pathlib import Path
from build_metadata_seed import fetch

NAMES = [
    'حمزة نمرة', 'مسار إجباري', 'كايروكي', 'وسط البلد', 'أبو', 'أحمد سعد',
    'عمرو مصطفى', 'مصطفى قمر', 'إيهاب توفيق', 'هشام عباس', 'محمد منير',
    'علي الحجار', 'لطيفة', 'سميرة سعيد', 'ماجد المهندس', 'كاظم الساهر',
    'تامر عرفة', 'صابر الرباعي', 'ملحم زين', 'عاصي الحلاني', 'وائل كفوري',
    'فضل شاكر', 'نانسي زعبلاوي', 'يارا', 'نوال الزغبي', 'نجوى كرم',
    'أحمد كامل', 'عزيز مرقة', 'محمد سعيد', 'أحمد عدوية', 'حسن شاكوش',
    'عمر كمال', 'حمو بيكا', 'عبد الباسط حمودة', 'تامر عاشور', 'مسلم',
    'أحمد مكي', 'مروان بابلو', 'مروان موسى', 'شاهين', 'أبيوسف',
    'محمد رمضان', 'رامي صبري', 'أحلام', 'أصالة نصري', 'حمود الخضر',
    'Ariana Grande', 'SZA', 'Kendrick Lamar', 'Beyonce', 'Rihanna',
    'Justin Timberlake', 'Lady Gaga', 'Shawn Mendes', 'Olivia Rodrigo',
    'Dua Lipa', 'Harry Styles', 'Miley Cyrus', 'Khalid', 'Post Malone',
    'Travis Scott', 'Eminem', 'Jay-Z', 'Kanye West', 'J Balvin', 'Bad Bunny',
    'Karol G', 'Rosalía', 'Camila Cabello', 'Selena Gomez', 'Lana Del Rey',
    'Sam Smith', 'Imagine Dragons', 'Maroon 5', 'Linkin Park', 'Queen',
    'The Beatles', 'Elvis Presley', 'Stevie Wonder', 'Whitney Houston',
    'Celine Dion', 'Alicia Keys', 'Chris Brown', 'Usher', 'Pharrell Williams',
    'David Guetta', 'Calvin Harris', 'Avicii', 'Enrique Iglesias',
]

if __name__ == '__main__':
    path = Path(__file__).resolve().parents[1] / 'app' / 'metadata-seed.json'
    data = json.loads(path.read_text(encoding='utf-8'))
    with ThreadPoolExecutor(max_workers=3) as pool:
        jobs = {pool.submit(fetch, name, 2): name for name in NAMES}
        for future in as_completed(jobs):
            try:
                directory = future.result()
                data['directories'][directory['catalogArtist']['artistId']] = directory
                # Checkpoint each completed artist so a failed request loses no work.
                path.write_text(json.dumps(data, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
                print('Added:', jobs[future], flush=True)
            except Exception as error:
                print('Skipped:', jobs[future], type(error).__name__, flush=True)
