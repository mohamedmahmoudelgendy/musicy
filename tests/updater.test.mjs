import test from 'node:test';
import assert from 'node:assert/strict';
import { mayCheckUpdate, updateFromRelease } from '../app/android-updates.js';

test('only new stable tags with the exact uploaded, bounded APK can become available', () => {
  const url = 'https://github.com/mohamedmahmoudelgendy/musicy-releases/releases/download/android-v20/Musicy-android.apk';
  const asset = { name: 'Musicy-android.apk', state: 'uploaded', browser_download_url: url, size: 25 * 1024 * 1024 };
  const release = { tag_name: 'android-v20', assets: [asset] };
  const oldAsset = { ...asset, browser_download_url: url.replace('/musicy-releases/', '/musicy/') };
  assert.equal(updateFromRelease({ ...release, assets: [oldAsset] }, 19), null);
  assert.deepEqual(updateFromRelease(release, 19), { version: 20, url, size: asset.size });
  assert.equal(updateFromRelease(release, 20), null);
  assert.equal(updateFromRelease(release, 21), null);
  assert.equal(updateFromRelease({ ...release, tag_name: 'android-v99' }, 19), null);
  assert.equal(updateFromRelease({ ...release, prerelease: true }, 19), null);
  assert.equal(updateFromRelease({ ...release, assets: [] }, 19), null);
  assert.equal(updateFromRelease({ ...release, assets: [{ ...asset, size: 600 * 1024 * 1024 }] }, 19), null);
});

test('poll timing observes four-hour interval, visibility and offline policy', () => {
  const interval = 4 * 3600 * 1000;
  const normal = { mode: 'normal', now: interval, nextCheck: interval, checking: false };
  assert.equal(mayCheckUpdate(normal), true);
  assert.equal(mayCheckUpdate({ ...normal, now: interval - 1 }), false);
  assert.equal(mayCheckUpdate({ ...normal, hidden: true }), false);
  assert.equal(mayCheckUpdate({ ...normal, checking: true, forced: true }), false);
  assert.equal(mayCheckUpdate({ ...normal, mode: 'saver' }), false);
  assert.equal(mayCheckUpdate({ ...normal, mode: 'saver', forced: true }), true);
  assert.equal(mayCheckUpdate({ ...normal, mode: 'offline', forced: true }), false);
});
