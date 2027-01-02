"""Add reviewed search spellings to the bundled metadata seed."""
import json
from pathlib import Path

ALIASES = {
    'Amr Diab': ['Amr Diab', '3amr Diab'],
    'Ramy Sabry': ['Rami Sabri', 'Ramy Sabri'],
    'Ramy Gamal': ['Rami Gamal', 'Ramy Jamal'],
    'Tamer Ashour': ['Tamer Ashur', 'Tamer Ashour'],
    'Sherine': ['Sherine Abdel Wahab', 'Shereen'],
    'Assala Nasri': ['Asala', 'Assala', 'Asala Nasri'],
    'Elissa': ['Elisa'], 'Angham': ['Angham', 'Anghaam'],
    'Mohamed Hamaki': ['Mohamed Hamaqi', 'محمد حماقي'],
    'Bahaa Sultan': ['Bahaa Soltan'], 'Tamer Hosny': ['Tamer Hosni'],
    'Wegz': ['Wegz Egypt'], 'Ahmed Sheba': ['Ahmed Shiba'],
    'Hamza Namira': ['حمزة نمرة'], 'Cairokee': ['كايروكي', 'Cairo Kee'],
    'Taylor Swift': ['تايلور سويفت'], 'The Weeknd': ['ذا ويكند'],
    'Adele': ['أديل'], 'Billie Eilish': ['بيلي آيليش'],
    'Drake': ['دريك'], 'Ed Sheeran': ['إد شيران'], 'Bruno Mars': ['برونو مارس'],
    'Michael Jackson': ['مايكل جاكسون'], 'Coldplay': ['كولدبلاي'],
    'Shakira': ['شاكيرا'], 'Beyonce': ['Beyoncé', 'بيونسيه'],
    'Justin Bieber': ['جاستن بيبر'], 'Dua Lipa': ['دوا ليبا'],
    'Rihanna': ['ريهانا'], 'Ariana Grande': ['أريانا غراندي'],
    'The Beatles': ['البيتلز'], 'Queen': ['كوين'],
}

if __name__ == '__main__':
    path = Path(__file__).resolve().parents[1] / 'app' / 'metadata-seed.json'
    data = json.loads(path.read_text(encoding='utf-8'))
    for directory in data['directories'].values():
        artist = directory['catalogArtist']
        names = [artist['title'], *artist.get('aliases', [])]
        artist['aliases'] = list(dict.fromkeys([
            *artist.get('aliases', []), *(alias for name in names for alias in ALIASES.get(name, []))
        ]))
    path.write_text(json.dumps(data, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
