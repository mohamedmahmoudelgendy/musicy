# Alpha Music
Windows local web player. Open START.cmd and visit http://127.0.0.1:41735.
For a fresh Python 3.11+ installation: python -m venv .venv, then .venv\Scripts\python -m pip install -r requirements.txt.

Aymmora supplies the Arabic SQLite catalog, artist aliases, album browser, playback validation, and library. The Arabic online adapter uses Aymmora's public Albumaty worker. English search and album browsing use ytmusicapi; the local Python server resolves available audio streams for playback inside the app. Source prioritization and storing complete files in IndexedDB are informed by Musicfy. Third-party sources may change availability. Guest library and files are stored in this browser profile.

Open an artist to browse albums or search a recording by its title. The home page offers Arabic, global and mixed collections. Right-click an Arabic track to save available full audio offline. Use Import audio to add an existing file; its embedded tags become searchable.

