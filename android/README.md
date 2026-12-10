# Musicy for Android

Build from this directory with JDK 17, Android SDK 35, Gradle 8.10.2, and a host Python 3.13 installation available to Chaquopy.

Run gradle :app:assembleDebug. The signed sideload build is app/build/outputs/apk/debug/app-debug.apk. It includes arm64-v8a and x86_64 and requires Android 7.0 or newer with an up-to-date Android System WebView.

The build bundles the web assets and Python backend from the parent directory. The server listens only on 127.0.0.1 inside the Android app. Library data and cached audio use the app's private WebView storage. Imported files are selected with the system picker. Streaming requires the same external music sources as the desktop app. Existing desktop browser libraries are separate.

## Cache and history UI

Settings > Cache & history shows individual sizes and removal controls for searches, played tracks,
recent albums and artists, audio caches, saved offline tracks, and cached catalog entries. History
removal does not remove favorites, playlists, or offline audio. The blue palette also applies
to the launcher and install icons.

## Preview UI changes on the emulator

Start the MusicyQA emulator and open the installed Musicy debug app once so it
extracts its web assets. From the project root on Windows, run:

    .venv\Scripts\python.exe android\preview_ui.py

The command copies the local HTML, CSS, JavaScript and genre artwork into the installed debug
app and restarts it. It keeps the app's library and audio cache. Use one running
emulator. Android code, Python backend changes, and other packaged assets still
use the Android Studio debug run workflow.
