'use strict';

const { createHash } = require('node:crypto');
const { readPinned } = require('./nursery');
const { mountNurseryPlayer } = require('./nurseryPlayer');

const prefix = 'personal-handbooks/nursery/core-30-audio-v1/';
const manifestHash = '81bbd5d9f383cbfa96c62db1f3669a70e546188c17a5015e85a4847586280bc9';
const validClip = /^(?:00[1-9]|0[12][0-9]|030)-(?:normal|slow)\.wav$/;
const script = '(' + mountNurseryPlayer.toString() + ')();';
const scriptHash = createHash('sha256').update(script).digest('base64');
const style = '<style>.nursery-audio{display:flex;gap:.5rem;align-items:center;flex-wrap:wrap;margin:.7rem 0}.nursery-audio button{min-height:44px;padding:.4em .9em;border:1px solid var(--muted);border-radius:.45rem;background:transparent;color:var(--ink);font:inherit;cursor:pointer}.nursery-audio button[aria-pressed="true"]{background:var(--ink);color:white}.nursery-audio [role="status"]{font-size:.85em}</style>';

async function openRelease(root, digest = manifestHash) {
  const manifest = JSON.parse(await readPinned(root, prefix + 'manifest.json', digest, 32 * 1024));
  return {
    async readClip(name) {
      if (!validClip.test(name) || !Object.hasOwn(manifest.clips, name)) throw new Error('INVALID_CLIP');
      const clip = manifest.clips[name];
      return readPinned(root, prefix + name, clip.sha256, Math.min(clip.bytes, 4 * 1024 * 1024));
    },
  };
}

function renderAudioPage(page, modern = false) {
  const html = page.toString('utf8');
  return (modern ? html : html.replace('<main>', style + '<main>'))
    .replace('</main>', () => '<script>' + script + '</script></main>');
}

module.exports = { openRelease, renderAudioPage, scriptHash, validClip };
