export function spellingKey(value = '') {
  return value.normalize('NFKC').toLowerCase()
    .replace(/\p{Script=Latin}+/gu, (part) => part.normalize('NFD'))
    .replace(/\p{M}|\p{Cf}|\u0640/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function foldArabic(spelling) {
  return spelling.replace(/[أإآٱ]/g, 'ا').replace(/[ةۀہ]/g, 'ه')
    .replace(/[ىیئ]/g, 'ي').replace(/ؤ/g, 'و').replace(/ک/g, 'ك')
    .replace(/(?<=\p{Script=Arabic})ء(?= |$)/gu, '')
    .replace(/[٠-٩۰-۹]/g, (digit) => String(digit.charCodeAt(0) & 0x0f));
}

export function searchKey(value) {
  return foldArabic(spellingKey(value));
}

export function compactSearchKey(value) {
  return searchKey(value).replace(/ /g, '');
}

export function recordingMatchKey(value) {
  return spellingKey(value).replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه');
}

const roman = {
  ا: 'a', ب: 'b', ت: 't', ث: 't', ج: 'g', ح: 'h', خ: 'x', د: 'd', ذ: 'z',
  ر: 'r', ز: 'z', س: 's', ش: 'sh', ص: 's', ض: 'd', ط: 't', ظ: 'z', ع: '',
  غ: 'gh', ف: 'f', ق: 'q', ك: 'k', ل: 'l', م: 'm', ن: 'n', ه: 'h', و: 'w',
  ي: 'y', ء: ''
};

export function phoneticKey(value) {
  if (!/\p{L}/u.test(value)) return value;
  return [...value].map((letter) => roman[letter] ?? letter).join('')
    .replace(/kh|5/g, 'x').replace(/7/g, 'h').replace(/3/g, '')
    .replace(/q/g, 'k').replace(/j/g, 'g')
    .replace(/[aeiouyw]/g, '').replace(/(.)\1+/g, '$1');
}

export function queryTokens(value) {
  return splitTokens(searchKey(value));
}

export const splitTokens = (phrase) => phrase.split(' ').filter(Boolean).slice(0, 12);

export function oneEdit(left, right) {
  if (Math.min(left.length, right.length) < 4 || Math.abs(left.length - right.length) > 1) return false;
  const at = [...left].findIndex((letter, index) => letter !== right[index]);
  if (at < 0) return right.length - left.length <= 1;
  if (left.length === right.length) {
    return left.slice(at + 1) === right.slice(at + 1)
      || (left[at] === right[at + 1] && left[at + 1] === right[at] && left.slice(at + 2) === right.slice(at + 2));
  }
  return left.length < right.length ? left.slice(at) === right.slice(at + 1) : left.slice(at + 1) === right.slice(at);
}

export function titleAndArtistMatch(tokens, titles, artists, strict = false) {
  return artists.some((artist) => {
    const rest = [...tokens];
    if (!splitTokens(artist).every((name) => {
      const sound = phoneticKey(name);
      const index = rest.findIndex((word) => word === name || (!strict && sound.length >= 2 && phoneticKey(word) === sound));
      if (index < 0) return false;
      rest.splice(index, 1);
      return true;
    })) return false;
    return rest.length > 0 && titles.some((title) => {
      const words = splitTokens(title);
      return rest.every((token) => {
        const index = words.findIndex((word) => word.startsWith(token) || (!strict && oneEdit(token, word)));
        if (index < 0) return false;
        words.splice(index, 1);
        return true;
      });
    });
  });
}

const live = /(?:^| )(?:live|concert|لايف|حفل(?:[هة]|ات)?)(?= |$)/g;
const remix = /(?:^| )(?:remix|ريمكس)(?= |$)/g;
const cover = /(?:^| )(?:cover|كوفر)(?= |$)/g;
const preview = /(?:^| )(?:preview|snippet|sample|مقتطف|معاين[هة])(?!\S)/g;
const recordingQualifiers = [
  ['acoustic', /(?:^| )acoustic(?= |$)/g],
  ['instrumental', /(?:^| )instrumental(?= |$)/g],
  ['radio-edit', /(?:^| )radio edit(?= |$)/g],
  ['sped-up', /(?:^| )sped up(?= |$)/g],
  ['slowed', /(?:^| )slowed(?= |$)/g],
  ['demo', /(?:^| )demo(?= |$)/g]
];

export function versionedQuery(value) {
  const spelling = spellingKey(value);
  let title = spelling;
  const variants = [];
  for (const [variant, pattern] of [['preview', preview], ['live', live], ['remix', remix], ['cover', cover], ...recordingQualifiers]) {
    if (title.search(pattern) < 0) continue;
    title = title.replace(pattern, ' ').replace(/\s+/g, ' ').trim();
    variants.push(variant);
  }
  return { spelling: title, phrase: foldArabic(title), variant: variants.sort().join(' ') };
}
