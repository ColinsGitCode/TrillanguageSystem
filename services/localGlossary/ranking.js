'use strict';

const { parseTrilingualMarkdown } = require('../cardFormat/markdownParser');
const { normalizeSurface, normalizeTerm } = require('./localGlossaryNormalizer');
const { normalizeReading, plainText } = require('./validation');

function addGlossPair(output, language, sourceText, zhGloss, sourceKind, sourceId, confidence = 'high') {
  const source = plainText(sourceText);
  const gloss = plainText(zhGloss);
  if (!source || !gloss) return;
  output.push({ language, source, zhGloss: gloss, sourceKind, sourceId, confidence });
}

function generationGlossPairs(row) {
  const output = [];
  const parsed = parseTrilingualMarkdown(row.markdown_content || '');
  for (const language of ['en', 'ja']) {
    for (const example of parsed.sections[language].examples || []) {
      addGlossPair(output, language, example.text, example.translation, 'current-card', row.id);
    }
  }
  if (row.zh_translation) {
    addGlossPair(output, 'en', row.en_translation, row.zh_translation, 'current-card', row.id);
    addGlossPair(output, 'ja', row.ja_translation, row.zh_translation, 'current-card', row.id);
    if (row.phrase_language === 'en') addGlossPair(output, 'en', row.phrase, row.zh_translation, 'current-card', row.id);
    if (row.phrase_language === 'ja') addGlossPair(output, 'ja', row.phrase, row.zh_translation, 'current-card', row.id);
  }

  let block = {};
  const flushBlock = () => {
    if (block.zh) {
      addGlossPair(output, 'en', block.en, block.zh, 'current-card', row.id);
      addGlossPair(output, 'ja', block.ja, block.zh, 'current-card', row.id);
    }
    block = {};
  };
  for (const line of String(row.markdown_content || '').split(/\r?\n/u)) {
    if (/^###\s+/u.test(line)) flushBlock();
    const labeled = /^\s*[-*]?\s*\*\*(English|英文|日本語|日语|中文)\*\*\s*[：:]\s*(.+)$/iu.exec(line);
    if (!labeled) continue;
    const label = labeled[1].toLocaleLowerCase();
    if (label === 'english' || label === '英文') block.en = labeled[2];
    else if (label === '日本語' || label === '日语') block.ja = labeled[2];
    else block.zh = labeled[2];
  }
  flushBlock();
  return output;
}

function findExactPair(pairs, language, text) {
  const query = normalizeSurface(text).toLocaleLowerCase(language === 'en' ? 'en-US' : 'ja-JP');
  return pairs.find((pair) => (
    pair.language === language
    && normalizeSurface(pair.source).toLocaleLowerCase(language === 'en' ? 'en-US' : 'ja-JP') === query
  )) || null;
}

async function findPair(pairs, language, term) {
  const exact = findExactPair(pairs, language, term.aliases[0] || term.normalizedForm);
  if (exact) return exact;
  const querySurfaces = new Set(term.aliases.map((item) => normalizeSurface(item).toLocaleLowerCase(language === 'en' ? 'en-US' : 'ja-JP')));
  for (const pair of pairs) {
    if (pair.language !== language) continue;
    // A card or textbook pair translates one form. Deinflecting it as broadly
    // as the selection would give 楽しい the translation of the textbook's
    // 楽しかった (刚才真愉快), so its source keeps the narrower rule.
    const normalized = await normalizeTerm(pair.source, language, { inflectedPhrases: false });
    const candidates = normalized.aliases.map((item) => normalizeSurface(item).toLocaleLowerCase(language === 'en' ? 'en-US' : 'ja-JP'));
    if (candidates.some((item) => querySurfaces.has(item))) return pair;
  }
  return null;
}

function mapGloss(pair) {
  return {
    id: pair.id || null,
    zhGloss: pair.zhGloss,
    sourceKind: pair.sourceKind,
    sourceId: pair.sourceId || null,
    confidence: pair.confidence,
    version: pair.version || null,
    lemma: pair.lemma || null,
    reading: pair.reading || null,
    partOfSpeech: pair.partOfSpeech || null,
    dictionaryVersion: pair.dictionaryVersion || null,
    senseKey: pair.senseKey || null,
    sourceDetail: pair.sourceDetail || null,
    matchReason: pair.matchReason || null,
  };
}

function isDictionaryBridge(entry) {
  return entry.sourceRef?.translationPath === 'jmdict-simplified-eng-to-ecdict-zh';
}

function dictionarySourceDetail(entry) {
  if (entry.sourceId === 'three-lans-curated-starter') return '精选本地词典';
  if (entry.sourceId === 'zhwiktionary-ja-direct') return '中文维基词典 · 直接日中';
  if (isDictionaryBridge(entry)) return 'JMdict · 英中桥接';
  if (entry.sourceId === 'ecdict') return 'ECDICT';
  return entry.sourceId || '本地词典';
}

// Dictionary part-of-speech strings are heterogeneous: ECDICT writes "n." /
// "vt." / "noun phrase", JMdict writes "n, vs, vt" / "adj-i", and the Chinese
// Wiktionary extraction writes traditional "名詞" / "動詞". Tokenising and
// comparing tags beats a single regex, which previously missed "adj-i" and
// every traditional-Chinese tag.
function partOfSpeechTags(partOfSpeech) {
  return String(partOfSpeech || '')
    .toLocaleLowerCase('en-US')
    .split(/[\s,/;、]+/u)
    .map((tag) => tag.replace(/\.+$/u, ''))
    .filter(Boolean);
}

function partOfSpeechMatches(partOfSpeech, hint) {
  const value = String(partOfSpeech || '');
  if (!value || !hint) return false;
  const tags = partOfSpeechTags(value);
  if (hint === 'adjective') {
    return tags.some((tag) => tag === 'adj' || tag === 'adjective' || tag.startsWith('adj-'))
      || /形容詞|形容词/u.test(value);
  }
  if (hint === 'noun') {
    return tags.some((tag) => tag === 'n' || tag === 'noun' || tag === 'pn' || tag.startsWith('n-'))
      || /名詞|名词/u.test(value);
  }
  if (hint === 'verb') {
    return tags.some((tag) => (
      ['v', 'vt', 'vi', 'vs', 'vk', 'vz', 'verb'].includes(tag) || /^v[1-5]/u.test(tag)
    )) || /動詞|动词/u.test(value);
  }
  return false;
}

const EN_SUBJECT_PRONOUNS = new Set(['i', 'we', 'you', 'they', 'he', 'she', 'it']);
const EN_VERB_CUES = new Set([
  'will', 'would', 'can', 'could', 'shall', 'should', 'may', 'might', 'must',
  'do', 'does', 'did', "don't", "doesn't", "didn't", 'let', 'lets', "let's", 'please',
  'to', 'not', 'never', 'also', 'always',
]);
const EN_MOTION_VERBS = new Set([
  'go', 'goes', 'going', 'went', 'gone', 'come', 'comes', 'came', 'walk', 'walked',
  'drive', 'drove', 'travel', 'travelled', 'traveled', 'return', 'returned', 'back', 'get', 'got',
]);
const EN_ADJECTIVE_CUES = new Set([
  'is', 'are', 'was', 'were', 'be', 'been', 'being', 'am',
  'look', 'looks', 'looked', 'seem', 'seems', 'seemed', 'feel', 'feels', 'felt',
  'become', 'becomes', 'became', 'stay', 'stays', 'remain', 'remains',
  'very', 'quite', 'really', 'so', 'too', 'more', 'most', 'less', 'rather', 'pretty',
]);
const EN_DETERMINERS = new Set([
  'a', 'an', 'the', 'this', 'that', 'these', 'those', 'my', 'your', 'his', 'her',
  'its', 'our', 'their', 'some', 'any', 'every', 'no', 'each', 'another', 'one',
]);
const EN_PREPOSITIONS = new Set([
  'in', 'on', 'at', 'of', 'for', 'with', 'from', 'by', 'about', 'into', 'during',
  'after', 'before', 'over', 'under', 'through', 'between', 'against', 'around',
  'near', 'since', 'until', 'without', 'within',
]);
const EN_AUXILIARIES = new Set([
  'am', 'are', 'be', 'been', 'being', 'can', 'could', 'did', 'do', 'does', 'had',
  'has', 'have', 'is', 'may', 'might', 'must', 'shall', 'should', 'was', 'were',
  'will', 'would',
]);
// Bounded list of frequent finite verb forms. Used only to tell "the <noun>
// <verb>" apart from attributive "the <adjective> <noun>"; anything outside the
// list simply falls back to the attributive reading.
const EN_COMMON_VERB_FORMS = new Set([
  ...EN_AUXILIARIES,
  'fell', 'fall', 'falls', 'went', 'goes', 'go', 'came', 'comes', 'come',
  'seems', 'seem', 'looks', 'look', 'costs', 'cost', 'works', 'work',
  'opens', 'open', 'closes', 'close', 'starts', 'start', 'ends', 'end',
  'arrives', 'arrive', 'happened', 'happens', 'happen', 'began', 'begins', 'begin',
  'became', 'becomes', 'become', 'gave', 'gives', 'give', 'took', 'takes', 'take',
  'made', 'makes', 'make', 'said', 'says', 'say', 'told', 'tells', 'tell',
  'stood', 'stands', 'remains', 'remained', 'stayed', 'stays', 'broke', 'breaks',
  'ran', 'runs', 'run', 'sat', 'sits', 'rose', 'rises', 'grew', 'grows',
  'changed', 'changes', 'moved', 'moves', 'stopped', 'stops',
  'continued', 'continues', 'appeared', 'appears', 'contains', 'contained',
  'includes', 'included', 'needs', 'need', 'wants', 'want',
]);

// Picks a dictionary sense, not a syntactic label: in "a spring day" the useful
// sense of "spring" is still the noun 春天, so determiners resolve to noun.
// Returns null whenever no cue is confident, because a wrong hint actively
// reorders the candidate list toward the wrong sense.
function inferEnglishPartOfSpeech(context, surface) {
  const normalizedContext = String(context || '').normalize('NFKC').toLocaleLowerCase('en-US');
  const normalizedSurface = String(surface || '').normalize('NFKC').toLocaleLowerCase('en-US');
  if (!normalizedContext || !normalizedSurface || normalizedSurface.includes(' ')) return null;
  const index = normalizedContext.indexOf(normalizedSurface);
  if (index < 0) return null;
  const before = normalizedContext.slice(0, index);
  const after = normalizedContext.slice(index + normalizedSurface.length);
  const previous = /([a-z][a-z'-]*)\W*$/u.exec(before)?.[1] || '';
  const beforePrevious = /([a-z][a-z'-]*)\W+[a-z][a-z'-]*\W*$/u.exec(before)?.[1] || '';
  const next = /^\W*([a-z][a-z'-]*)/u.exec(after)?.[1] || '';

  if (previous === 'to') {
    // "went to school" is a destination noun; "want to book" is an infinitive.
    return EN_MOTION_VERBS.has(beforePrevious) ? 'noun' : 'verb';
  }
  if (EN_VERB_CUES.has(previous)) return 'verb';
  if (EN_SUBJECT_PRONOUNS.has(previous)) return 'verb';
  if (EN_ADJECTIVE_CUES.has(previous)) return 'adjective';
  if (EN_DETERMINERS.has(previous)) {
    // "the public schedule" is attributive; "the book fell" is a subject noun.
    return next && !EN_COMMON_VERB_FORMS.has(next) ? 'adjective' : 'noun';
  }
  if (EN_PREPOSITIONS.has(previous)) return 'noun';
  if (!previous) {
    // Sentence-initial: "Book a room" is imperative, "Spring is coming" is not.
    if (EN_DETERMINERS.has(next)) return 'verb';
    if (EN_AUXILIARIES.has(next)) return 'noun';
    return null;
  }
  if (next && EN_AUXILIARIES.has(next)) return 'noun';
  return null;
}

// Japanese relies on the particle that follows the term rather than word order.
function inferJapanesePartOfSpeech(context, surface) {
  const normalizedContext = String(context || '').normalize('NFKC');
  const normalizedSurface = String(surface || '').normalize('NFKC');
  if (!normalizedContext || !normalizedSurface) return null;
  const index = normalizedContext.indexOf(normalizedSurface);
  if (index < 0) return null;
  const after = normalizedContext.slice(index + normalizedSurface.length);
  if (!after) return null;
  if (/^(?:する|して|した|します|しない|され|でき)/u.test(after)) return 'verb';
  if (/^な(?:[^\s]|$)/u.test(after)) return 'adjective';
  if (/^(?:です|だ|である|でした)/u.test(after)) return 'noun';
  if (/^[をがはもにへとでのやか]/u.test(after)) return 'noun';
  if (/^(?:から|まで|より)/u.test(after)) return 'noun';
  return null;
}

function inferContextPartOfSpeech(language, context, surface) {
  if (!context) return null;
  return language === 'en'
    ? inferEnglishPartOfSpeech(context, surface)
    : inferJapanesePartOfSpeech(context, surface);
}

function rankDictionaryEntries(entries, options) {
  const readingHint = normalizeReading(options.reading);
  const contextPartOfSpeech = inferContextPartOfSpeech(options.language, options.context, options.text);
  const formOrder = new Map(options.forms.map((form, index) => [form, index]));
  const ranked = entries.map((entry) => {
    const entryReading = normalizeReading(entry.reading);
    const readingMatched = Boolean(readingHint && entryReading && readingHint === entryReading);
    const readingMismatched = Boolean(readingHint && entryReading && readingHint !== entryReading);
    const contextMatched = Boolean(
      contextPartOfSpeech && partOfSpeechMatches(entry.partOfSpeech, contextPartOfSpeech)
    );
    const curated = entry.sourceId === 'three-lans-curated-starter';
    const directJapaneseChinese = entry.sourceId === 'zhwiktionary-ja-direct';
    const bridge = isDictionaryBridge(entry);
    const formRank = formOrder.get(entry.normalizedForm) ?? 99;
    const score = (1000 - formRank * 100)
      + (readingMatched ? 500 : 0)
      - (readingMismatched ? 180 : 0)
      + (contextMatched ? 140 : 0)
      + (curated ? 100 : 0)
      + (directJapaneseChinese ? 80 : 0)
      - (bridge ? 120 : 0);
    let confidence = curated ? 'high' : 'medium';
    // Bridge glosses are pivoted through English and stay low no matter how well
    // the context matched; a confirmed context cue lifts any direct source.
    if (bridge) confidence = 'low';
    else if (contextMatched) confidence = 'high';
    const matchReason = readingMatched
      ? 'reading'
      : contextMatched
        ? 'context'
        : formRank === 0
          ? 'exact-form'
          : 'normalized-form';
    return {
      entry,
      score,
      readingMatched,
      contextMatched,
      confidence,
      matchReason,
    };
  }).sort((left, right) => right.score - left.score || left.entry.id - right.entry.id);

  const distinct = [];
  const seen = new Set();
  for (const candidate of ranked) {
    const key = [
      normalizeReading(candidate.entry.reading),
      candidate.entry.partOfSpeech || '',
      candidate.entry.zhGloss,
    ].join('\u0000');
    if (seen.has(key)) continue;
    seen.add(key);
    distinct.push(candidate);
  }
  const ambiguous = distinct.length > 1;
  return distinct.map((candidate) => {
    let confidence = candidate.confidence;
    if (
      confidence === 'high'
      && ambiguous
      && !candidate.readingMatched
      && !candidate.contextMatched
    ) confidence = 'medium';
    return mapGloss({
      ...candidate.entry,
      sourceKind: 'dictionary',
      sourceId: candidate.entry.id,
      sourceDetail: dictionarySourceDetail(candidate.entry),
      confidence,
      matchReason: candidate.matchReason,
    });
  });
}

function selectDictionaryAlternatives(primary, ranked, limit = 4) {
  const alternatives = ranked.slice(1);
  if (!primary || alternatives.length <= limit) return alternatives.slice(0, limit);

  const selected = [];
  const selectedKeys = new Set();
  const primaryReading = normalizeReading(primary.reading);
  const add = (candidate) => {
    if (!candidate || selected.length >= limit) return;
    const key = [candidate.id || '', candidate.senseKey || '', candidate.zhGloss].join('\u0000');
    if (selectedKeys.has(key)) return;
    selectedKeys.add(key);
    selected.push(candidate);
  };

  // Preserve at least one alternative pronunciation before same-reading senses fill the menu.
  add(alternatives.find((candidate) => (
    normalizeReading(candidate.reading) !== primaryReading
  )));
  alternatives.forEach(add);
  return selected;
}

module.exports = {
  generationGlossPairs,
  findPair,
  findExactPair,
  mapGloss,
  partOfSpeechMatches,
  inferEnglishPartOfSpeech,
  inferJapanesePartOfSpeech,
  inferContextPartOfSpeech,
  rankDictionaryEntries,
  selectDictionaryAlternatives,
};
