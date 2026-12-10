'use strict';

function collection(key, title) {
  const base = '/handbook/' + key;
  return Object.freeze({ key, title, base, home: base + '/lessons', saved: base + '/saved' });
}

const nursery = collection('nursery', '保育园日语');
const life = collection('life', '生活日语');
// Slugs are stable cross-device mark keys. Only new life packs reserve this prefix.
const forSlug = slug => slug.startsWith('life-') ? life : nursery;
const groupOf = slug => (slug.startsWith('grammar-') ? 'grammar' : 'scene');
module.exports = { nursery, life, forSlug, groupOf };
