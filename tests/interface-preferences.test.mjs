import assert from 'node:assert/strict';
import { bindInterfacePreferences, resolvedTheme, translate } from '../app/interface-preferences.js';

assert.equal(resolvedTheme('system', true), 'dark');
assert.equal(resolvedTheme('system', false), 'light');
assert.equal(resolvedTheme('dark', false), 'dark');
assert.equal(resolvedTheme('light', true), 'light');

const saved = new Map();
const classes = new Map();
const media = new EventTarget();
const selectors = { '#musicyTheme': {}, '#musicyLanguage': {} };
const meta = {};
const translated = {
  dataset: { message: 'Search', label: 'Search Musicy', placeholder: 'Songs, artists, albums…' },
  attributes: {},
  setAttribute(name, value) { this.attributes[name] = value; }
};
const root = { dataset: {}, classList: { toggle: (name, on) => classes.set(name, on) } };
media.matches = false;

globalThis.document = new EventTarget();
document.documentElement = root;
document.querySelector = () => meta;
document.querySelectorAll = () => [translated];
globalThis.matchMedia = () => media;
Object.defineProperty(globalThis, 'localStorage', { value: { setItem: (key, value) => saved.set(key, value) } });
let languageChanges = 0;
document.addEventListener('musicy-language', () => languageChanges++);
bindInterfacePreferences({ querySelector: key => selectors[key] });

assert.equal(root.dataset.theme, 'dark');
assert.equal(classes.get('wa-dark'), true);
assert.equal(root.dir, 'ltr');
assert.equal(translated.textContent, 'Search');

selectors['#musicyTheme'].value = 'system';
selectors['#musicyTheme'].onchange();
assert.equal(saved.get('musicy-theme'), 'system');
assert.equal(root.dataset.theme, 'light');
assert.equal(meta.content, '#D5C7CB');
media.matches = true;
media.dispatchEvent(new Event('change'));
assert.equal(root.dataset.theme, 'dark');

selectors['#musicyLanguage'].value = 'ar';
selectors['#musicyLanguage'].onchange();
assert.equal(saved.get('musicy-language'), 'ar');
assert.equal(root.dir, 'rtl');
assert.equal(root.lang, 'ar');
assert.equal(translated.textContent, 'بحث');
assert.equal(translated.attributes['aria-label'], 'ابحث في Musicy');
assert.equal(translate('{count} tracks', { count: 7 }), 'المقاطع: 7');
assert.equal(translate('Provider name'), 'Provider name');

selectors['#musicyLanguage'].value = 'en';
selectors['#musicyLanguage'].onchange();
assert.equal(root.dir, 'ltr');
assert.equal(translated.textContent, 'Search');
assert.equal(languageChanges, 2);
