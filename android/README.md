# Musicy for Android

Build from this directory with JDK 17, Android SDK 35, Gradle 8.10.2, and a host Python 3.13 installation available to Chaquopy.

Run gradle :app:assembleDebug. The signed sideload build is app/build/outputs/apk/debug/app-debug.apk. It includes arm64-v8a and x86_64 and requires Android 7.0 or newer with an up-to-date Android System WebView.

The build bundles the web assets and Python backend from the parent directory. The server listens only on 127.0.0.1 inside the Android app. Library data and cached audio use the app's private WebView storage. Imported files are selected with the system picker. Streaming requires the same external music sources as the desktop app. Existing desktop browser libraries are separate.
