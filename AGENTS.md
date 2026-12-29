# Musicy repository guidance

- Keep the shared web player in app/, Android wrapper in android/, and the
  local Python server in this repository. Android packages the same app/ assets.
- Read android/README.md before building or publishing an APK. Test Android
  playback and settings in the emulator where practical.
- Preserve the Android application ID, signing certificate and WebView origin
  for in-place upgrades. Do not clear user data when installing an update.
- For each user-facing Android release, increment versionCode, use the matching
  android-vN GitHub Releases tag, and attach the signed Musicy-android.apk.
  A push to main alone does not publish an Android update.

## Local-first workflow
- Treat the current local working tree as the source of truth. Review local files, git status and git diff before changes.
- Do not fetch, pull, compare against, or publish to GitHub unless the user explicitly requests it. Preserve uncommitted changes.
- Android releases and GitHub tags require explicit user authorization.
