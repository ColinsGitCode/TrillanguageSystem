function collection(key, title) {
  const base = '/handbook/' + key;
  const prefix = 'three-lans-' + key;
  return Object.freeze({
    key, title, base, home: base + '/lessons', saved: base + '/saved',
    seenKey: prefix + '-seen-v1', lastKey: prefix + '-last-v1',
  });
}

export const nursery = collection('nursery', '保育园日语');
export const life = collection('life', '生活日语');
// Slugs are stable cross-device mark keys. Only new life packs reserve this prefix.
export const forSlug = slug => slug.startsWith('life-') ? life : nursery;
export const collections = Object.freeze([nursery, life]);
