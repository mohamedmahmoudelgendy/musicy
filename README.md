# Musicy

## Android and continuing development

This is one project and one repository: the shared player lives in `app/`,
the local Python server is in the repository root, and the Android wrapper is in
`android/`. Open this cloned repository's root in Codex or Android Studio
rather than creating a separate copy for UI work.

Build 18 adds Previous to the compact mobile player and GitHub Releases updates.
Update verifies the package, version and signing certificate before opening
Android's installer. Android updates in place; playlists, settings and disk
cache are kept. See [Android build and release instructions](android/README.md).

Windows local web player. Open START.cmd and visit http://127.0.0.1:41735.
For a fresh Python 3.11+ installation: python -m venv .venv, then .venv\Scripts\python -m pip install -r requirements.txt.

Run the shared web tests from the repository root with `node --test` using
Node.js 24. The [GitHub Actions workflow](.github/workflows/checks.yml) also checks
Python syntax and assembles and lints the Android debug app. See the
[changelog](CHANGELOG.md) for development and release notes.

Aymmora supplies the Arabic SQLite catalog, artist aliases, album browser, playback validation, and library. The local Albumaty adapter ports the MIT-licensed Aymmora parsers and talks directly to Albumaty. English search and album browsing use ytmusicapi; the local Python server resolves available audio streams for playback inside the app. Source prioritization and storing complete files in IndexedDB are informed by Musicfy. Third-party sources may change availability. The library and files are stored in this browser profile.

Open an artist to browse albums or search a recording by its title. The home page offers Arabic, global and mixed collections. Right-click an Arabic track to save available full audio offline. Use Import audio to add an existing file; its embedded tags become searchable.


## Web 16 providers

MusicBrainz supplies artist aliases and release metadata when available. Playback tries a saved local file, YouTube Music, Audius, a regional source, then SoundCloud. The Esm3 backup retains the two explicit recording mappings from the original integration. Jamendo requires JAMENDO_CLIENT_ID and SoundCloud requires SOUNDCLOUD_ACCESS_TOKEN in the environment of the Python server. Configure these locally before starting the server. Unconfigured providers are skipped.

Analysis reports browser-visible transfer sizes locally. Settings stores audio quality for the next track.
