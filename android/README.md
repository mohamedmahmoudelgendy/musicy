# Musicy for Android

## Build the debug APK

Install JDK 17, Android SDK Platform 35, Android SDK Build-Tools 34.0.0, and host
Python 3.13. Set `JAVA_HOME` to the JDK and `ANDROID_HOME` to the SDK. Chaquopy
looks for `py -3.13` on Windows and `python3.13` on macOS and Linux.
The included Gradle Wrapper downloads and verifies Gradle 8.10.2.
Android's Python package versions are pinned in [app/requirements.txt](app/requirements.txt).

From the `android/` directory, run:

| Platform | Command |
| --- | --- |
| Windows PowerShell | `.\gradlew.bat :app:assembleDebug` |
| macOS or Linux | `bash ./gradlew :app:assembleDebug` |

The debug APK is `app/build/outputs/apk/debug/app-debug.apk`. It supports
`arm64-v8a` and `x86_64` devices on Android 7.0 (API 24) or newer with an
up-to-date Android System WebView.

Run the build online once to populate the Gradle and Python caches. With the SDK
and those dependencies available locally, rerun it with `--offline` before
`:app:assembleDebug`. Gradle's offline mode covers Gradle dependencies.
Rebuilding Python packages also needs a complete local wheel cache or
an existing up-to-date Chaquopy package build.

Add `:app:lintDebug` to run Android lint. GitHub Actions runs debug assembly and
lint, along with the shared web tests and Python syntax checks. Check Android
and WebView runtime behavior separately on the emulator or a device.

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

From build 46, publish the APK to https://github.com/mohamedmahmoudelgendy/musicy-releases
using GitHub Releases. Keep source commits and matching tags in the source repository.
Never push source history to the public APK repository. Build 46 is also published
on the original feed so older installations can migrate while that feed is public.
After privatization, users on build 45 or earlier must install the public APK manually.

An ordinary commit does not trigger an Android update. Increase the default `versionCode`
in `android/app/build.gradle`, build with the wrapper task `:app:assembleRelease`, and sign the APK with
the same key as the installations it should update. Verify the APK signature and package
before publishing it. Give the GitHub Release a tag such as `android-v18` (the number must
match the APK's versionCode), attach the signed file as `Musicy-android.apk`, and publish
as a stable, latest release. Do not check signing keys or APK files into source control.
Existing copies before build 18 need a manual update to get the update checker.

For the current published installation line, the signing certificate is the
existing local Android debug certificate. On the machine holding that same
key, build the release variant with:

    .\gradlew.bat :app:assembleRelease -PmusicyUseExistingDebugKeyForRelease=true

This opt-in uses the machine's existing debug key to retain update compatibility.
Verify its certificate SHA-256 against the published APK before uploading.
The default release build remains unsigned. Keep the signing key private and
back it up securely. A different key cannot update existing installations.

## Preview UI changes on the emulator

Start the MusicyQA emulator and open the installed Musicy debug app once so it
extracts its web assets. From the project root on Windows, run:

    .venv\Scripts\python.exe android\preview_ui.py

The command copies the local HTML, CSS, JavaScript and genre artwork into the installed debug
app and restarts it. It keeps the app's library and audio cache. Use one running
emulator. Android code, Python backend changes, and other packaged assets still
use the Android Studio debug run workflow.


## Capture local acceptance evidence

From the project root, run the inventory script before and after an in-place preview installation. Use the exact emulator or test-device serial shown by adb.

    .\android\Collect-MusicyQa.ps1 -Serial emulator-5554 -CaseId before-upgrade -ApkPath android\build\Musicy-19-Preview3.apk

Use a separate case ID for each view or exercise. Add -CaptureScreen only on a screen intended for QA. The script records the Android and WebView versions, package and installation timestamps, and the SHA-256 of the supplied APK. The evidence folder defaults to the system temporary directory. It does not inspect media metadata or change the selected device. The supplied APK hash identifies the local file. Verify the installed version and certificate separately.

The inventory preserves NOT_RUN until an actual check is performed. Record the exact scenario, expected result, observed result, evidence path and PASS, FAIL or BLOCKED in the release report. The chart and search fixtures validate controlled provider data. Keep live provider coverage, network byte totals and hardware audio checks as separate results.
