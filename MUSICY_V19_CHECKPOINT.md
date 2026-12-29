# Musicy — v19 preview checklist

Base: v18 / 2f62ba115d05a39615587f822dd6e5246d948c70. Same project, application ID and local WebView origin. No GitHub Release until Mohamed approves the emulator preview. Keep signing key and v18 APK safe; never uninstall as an update step.

## User requirements and current status

| Requirement | v19 preview / next step |
|---|---|
| Identify Charts / Trending / Daily Top sources | Current code: YouTube Music Explore and EG/global chart metadata; MusicBrainz for favorite-artist release metadata. Provider responses may omit a category or be delayed. |
| Top charts, Trending Now, Trending 20 Egypt, Daily Top Music: dedicated page, not expanded in Home | Implemented dedicated chart panel, Back, provider order/title and state. New Releases remains on Home. |
| Charts intermittent / navigating rapidly | Implemented named tiles even when empty, loading/retry, cached last successful metadata while refreshing, separate responses, no falsely substituted chart. Offline does not fetch; Data Saver explicit refresh. |
| Advanced search: track, artist, album, mixed queries and typos | Implemented metadata matching/ranking across known fields; local search immediately; synthetic tests. |
| Same artist in Arabic and English, no separate profiles per source | Implemented metadata entity matching, known aliases (Ramy Sabry, Ramy Gamal), source provenance; no blind matching uncertain same-name artists. Broader aliases need verified metadata. |
| Union albums/tracks from known sources, no duplicates | Implemented display merge of known directories/metadata, album identity and distinct editions. Artist albums paginated; opening all songs does not fetch every album. Live provider completeness unverified. |
| Stronger metadata sources | Current providers may differ in coverage, language and availability. Use authorized metadata APIs; don't invent missing recordings or acquire unauthorized audio. |
| Prevent background audio transfers | Implemented: likes, playlists, saved albums only store metadata. Adding to queue does not play. Startup restores selection/position without loading audio. |
| Data Saver, Normal, Offline Only | Implemented modes; default Saver, offline local files, abort in-flight browser requests when entering Offline, no automatic update checks in Saver, suppressed remote art in Saver/Offline. Native OS network changes and metered/Wi-Fi-only policy still require dedicated verification and implementation. |
| Network usage | Android UID received+sent counter sampled during app lifetime; web estimate avoids localhost. Wi-Fi/cellular split, precise per-category attribution, alert thresholds pending. |
| Search overhead / chart overhead | Saver requires explicit remote submit/refresh, local suggestions, cached metadata, bounded artist listing. Full cancel-when-query-changes and catalog request budget need further measurement/verification. |
| Artwork | Suppress external/proxy artwork in Saver/Offline, don't request icon for notification when blocked. Thumbnail sizing/cancellation and native notification decode limits outstanding. |
| Library data integrity and backup | Metadata-only export/merge utility and save error message; resume position separate from library writes. Android export text copy fallback. Full transactional DB migration, atomic local file+directory import, duplicate hashing, and storage indexes remain pending. |
| UX | More actions visible on track rows/cards; Play Next inserts without interrupting; queue add non-playing. Sleep timer while app running. Release update states still need dedicated UX testing. |
| Favorites vs On Device | Existing local import stays separate from likes; rename misleading Saved tracks, sort/search and richer offline management pending. |
| Playlist enhancements | Reorder/sort/search/bulk/duplicate handling, reversible shuffle, undo and local file tag editing pending. |
| Android background/audio | Test local audio, notification, lock-screen and app lifecycle; foreground service/native media session rework, BT/call/headphone tests, systematic origin/bridge hardening pending. |
| Arabic/English RTL, light/dark, private listening history, accessibility | Pending broader UI work; preserve current layouts and labels in preview. |
| Optional future features | Local stats, smart playlists, equalizer, consented metadata sync. Not added at launch of preview. |
| Build quality | Node mock/fixture checks; offline Gradle preview build and emulator verification separately. CI, Gradle wrapper, reproducible matrix across API/WebView versions and regression tests remain next steps. |

## QA acceptance
- Chart opens separate page, shows status, Retry/Back; navigate rapidly and return. Test failure, stale and empty fixtures without external tracks.
- Use Arabic/Latin aliases, typo, title + artist + album metadata, artist union, separate different versions/editions; fixtures and local data only.
- Before/after on an isolated emulator: idle startup, search, liking/playlist save/queue; no implicit audio transfers. Compare OS UID delta and note Wi-Fi/mobile separation is not measured here.
- Test local audio using a user-authorized file or generated test tone, not protected external music. Test pause/resume, Play Next, local import, library export/merge, and Offline. Never erase app storage.
- Verify APK manifest, version, package, signing certificate; install via adb -r only if matching existing test app; otherwise report mismatch, do not uninstall. Keep preview separate from stable release, wait for approval before push/publish.

## Preview 2 follow-up implementation
- Chart and personalized mix detail pages are separated from Home. Persist successful chart metadata (bounded, seven-day retention), cache on first launch, label stale/errors explicitly; no music bytes.
- Search cancellation added with old Android WebView signal fallback, same-query request reuse, known alias reindexing, cache and precise local suggestions; privacy guard for new search history.
- Favorites and On Device sections are separate, device and playlist filter/sort/manage controls, safe reorder and bulk remove confirmation; local originals untouched. New files validated, content SHA-256 deduplicated, atomic file/directory IndexedDB transaction and rollback; legacy imported entries preserved; metadata-only directory reads. Safe deletion of imported audio and tag editing remain separate tasks.
- APK updater Wi-Fi-only, progress percentage, cancel updater-owned download, unchanged package/certificate validation; optional check disabled in Offline. Native notification no external art duplicate transfers; bounded decode for local assets, receiver protected on older Android.
- Reversible upcoming shuffle, confirm clear Queue, optional private history, save position on a separate checkpoint. Backup is library metadata only, no audio; Android text copy fallback.
- Native per-app UID counter combines interfaces; mobile vs Wi-Fi division, real MB savings benchmarks and per-category thresholds still pending. More complete Android background media service, full bridge origin migration, language/RTL, theme, local tag editor, statistics/smart playlists/equalizer/sync, and build CI/API-test matrix require separate work; not claimed complete.
- Preview 1 assembled successfully offline and installed over v18 on MusicyQA (same certificate; original firstInstallTime unchanged). Retained queue/history visible and app Settings showed build 19. Preview 2 verification performed separately. No GitHub changes or protected external audio test.

## Verified final preview handoff (2026-12-29, Cairo)
- Build: `:app:assembleDebug --offline` succeeded; JS syntax checks and all 3 checked-in Node fixture suites passed (chart feed, search metadata, search session).
- APK: `android/build/Musicy-19-Preview2.apk` (46,843,132 bytes). SHA-256 `234C7DDE9A02B4943A58F52B0D6F8FA97B3EC082314E39645F8A6469B04E7345`. Application ID `app.musicy.player`, versionCode 19, versionName `19.0-preview.2`. Certificate SHA-256 matches v18: `fdfe62ec8df74db514ed18552ff54267a869afe7c13a96862f63ff0c397139c4`.
- Installed with `adb install -r` on MusicyQA, successful, original firstInstallTime preserved. App launched; Home and Settings displayed correctly, existing recent entries and 98-item queue visible. Native app remained foreground; no startup fatal error in checked log window. Network restored after isolated startup check. User interacting with emulator; no further taps or live provider/audio retrieval by assistant. Dedicated chart page behavior verified by code and fixtures, not confirmed visually on final emulator because settings was being operated.
- No push or published release. Review UI/authorized metadata and local audio, measure transferred bytes in a controlled before/after, then decide which remaining tasks must land before publishing. Do not mark unchecked roadmap items as implemented.
