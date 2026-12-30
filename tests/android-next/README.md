# Synthetic Android WebView checks

These fixtures generate WAV tones in memory. Fake provider URLs are mapped to
those blobs before setting media sources. No external music is downloaded.
The signal check uses Web Audio on the synthetic standby stream.

Build from `android/` with
` .\gradlew.bat -I ../tests/android-next/qa.gradle :app:assembleDebug --offline`
after setting up the SDK and Python as described in `android/README.md`.
Install the debug APK on a test emulator. The QA application ID is
`app.musicy.player.adaptiveqa`. Stop the normal Musicy app first because both
packages use the same localhost server port. Launch the QA activity with
`adb shell am start -n app.musicy.player.adaptiveqa/app.musicy.player.MainActivity`.

Find the QA process's WebView socket using
`adb shell cat /proc/net/unix` and forward it with
`adb forward tcp:9223 localabstract:webview_devtools_remote_<pid>`.
Run `python tests/android-next/run.py qa`, then `repeat` and `signal`
from the repository root. The host Python needs `websocket-client`.
These tests drive the open WebView and must only be run against the isolated QA
package. After testing, remove the forward and uninstall only the QA package.
Restart the normal app when finished.
