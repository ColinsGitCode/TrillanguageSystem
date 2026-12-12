'use strict';

const { nursery, life, forSlug } = require('../../app/lib/handbooks/collections.mjs');
const groupOf = slug => (slug.startsWith('grammar-') ? 'grammar' : 'scene');
module.exports = { nursery, life, forSlug, groupOf };
