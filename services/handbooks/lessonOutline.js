'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { activeSlugs, compareLessons, readActiveDigest, readVersion, releaseDir } = require('./lessonLibrary');
const { forSlug, groupOf } = require('./collections');

const summary = ({ slug, order, title }) => ({ slug, order, title });
const batchSize = 6;
const maxEntries = 128;

function createLessonOutline() {
  const cache = new Map();
  async function peer(root, slug) {
    const digest = await readActiveDigest(root, slug);
    if (!digest) return null;
    const file = path.join(root, releaseDir(slug, digest), 'lesson.json');
    // A removed, replaced or redirected release must not keep its catalog position.
    if (await fs.realpath(file) !== file) return null;
    const stat = await fs.stat(file, { bigint: true });
    if (!stat.isFile()) return null;
    const stamp = [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
    const hit = cache.get(file);
    if (hit && hit.stamp === stamp) return hit.info;
    const info = summary((await readVersion(root, slug, digest)).data);
    if (!hit && cache.size >= maxEntries) cache.delete(cache.keys().next().value);
    cache.set(file, { stamp, info });
    return info;
  }

  return async (source, current) => {
    const root = await fs.realpath(source);
    const { slug } = current.data;
    const names = (await activeSlugs(root)).filter(s => forSlug(s) === forSlug(slug) && groupOf(s) === groupOf(slug));
    if (!names.includes(slug)) return [];
    const peers = names.filter(s => s !== slug);
    const result = [summary(current.data)];
    for (let i = 0; i < peers.length; i += batchSize) {
      const rows = await Promise.all(peers.slice(i, i + batchSize).map(s => peer(root, s).catch(() => null)));
      result.push(...rows.filter(Boolean));
    }
    return result.sort(compareLessons);
  };
}

module.exports = { createLessonOutline };
