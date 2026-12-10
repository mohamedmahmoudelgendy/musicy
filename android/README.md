# Musicy for Android

Build from this directory with JDK 17, Android SDK 35, Gradle 8.10.2, and a host Python 3.13 installation available to Chaquopy.

Run gradle :app:assembleDebug. The signed sideload build is app/build/outputs/apk/debug/app-debug.apk. It includes arm64-v8a and x86_64 and requires Android 7.0 or newer with an up-to-date Android System WebView.

The build bundles the web assets and Python backend from the parent directory. The server listens only on 127.0.0.1 inside the Android app. Library data and cached audio use the app's private WebView storage. Imported files are selected with the system picker. Streaming requires the same external music sources as the desktop app. Existing desktop browser libraries are separate.

## Cache and history UI

Settings > Cache & history shows individual sizes and removal controls for searches, played tracks,
recent albums and artists, audio caches, saved offline tracks, and cached catalog entries. History
removal does not remove favorites, playlists, or offline audio. The blue palette also applies
to the launcher and install icons.

## Publish Android updates

Settings > App updates checks the latest public GitHub Release on launch, when returning to
the app (if due), and every four hours while the app is open. Check for updates checks immediately.
A newer release enables **Update** in Settings. After downloading, Musicy verifies the APK's
app ID, versionCode, and signing certificate and opens Android's installer when the app is in the
foreground. Android asks the user to confirm installing over the current app, and may first ask
to allow installs from Musicy. Returning to the app continues a pending download or installation.
No uninstall or data reset is performed. Keep the same app ID, WebView origin, and signing key
for future updates so the library, saved offline audio, disk cache, and preferences remain.
Session-only audio cached in RAM is not expected to survive an app restart.

An ordinary commit does not trigger an Android update. Increase the default `versionCode`
in `android/app/build.gradle`, build with `gradle :app:assembleRelease`, and sign the APK with
the same key as the installations it should update. Verify the APK signature and package
before publishing it. Give the GitHub Release a tag such as `android-v18` (the number must
match the APK's versionCode), attach the signed file as `Musicy-android.apk`, and publish
as a stable, latest release. Do not check signing keys or APK files into source control.
Existing copies before build 18 need a manual update to get the update checker.

## Preview UI changes on the emulator

Start the MusicyQA emulator and open the installed Musicy debug app once so it
extracts its web assets. From the project root on Windows, run:

    .venv\Scripts\python.exe android\preview_ui.py

The command copies the local HTML, CSS, JavaScript and genre artwork into the installed debug
app and restarts it. It keeps the app's library and audio cache. Use one running
emulator. Android code, Python backend changes, and other packaged assets still
use the Android Studio debug run workflow.
