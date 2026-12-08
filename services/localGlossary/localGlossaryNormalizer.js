'use strict';

const { analyzeJapaneseTokens } = require('../japaneseText/japaneseFurigana');

const EDGE_PUNCTUATION = /^[\s.,!?;:'"“”‘’()[\]{}<>《》【】、。！？：；]+|[\s.,!?;:'"“”‘’()[\]{}<>《》【】、。！？：；]+$/gu;

function normalizeSurface(value) {
  return String(value || '')
    .normalize('NFKC')
    .replace(/\s+/gu, ' ')
    .replace(EDGE_PUNCTUATION, '')
    .trim();
}

function englishAliases(value) {
  const normalized = normalizeSurface(value).toLocaleLowerCase('en-US');
  const aliases = new Set([normalized]);
  if (!/^[a-z][a-z '-]{2,}$/u.test(normalized) || normalized.includes(' ')) return [...aliases];
  if (normalized.endsWith('ies') && normalized.length > 4) aliases.add(`${normalized.slice(0, -3)}y`);
  if (normalized.endsWith('es') && normalized.length > 4) aliases.add(normalized.slice(0, -2));
  if (normalized.endsWith('s') && !normalized.endsWith('ss') && normalized.length > 3) aliases.add(normalized.slice(0, -1));
  if (normalized.endsWith('ied') && normalized.length > 4) aliases.add(`${normalized.slice(0, -3)}y`);
  if (normalized.endsWith('ed') && normalized.length > 4) {
    aliases.add(normalized.slice(0, -2));
    aliases.add(`${normalized.slice(0, -1)}`);
  }
  if (normalized.endsWith('ing') && normalized.length > 5) {
    const stem = normalized.slice(0, -3);
    aliases.add(stem);
    aliases.add(`${stem}e`);
  }
  return [...aliases].filter(Boolean);
}

const CONTRACTED_AUXILIARY_VERBS = new Set(['ちゃう', 'じゃう', 'ちまう', 'じまう']);

function isTeConjunction(token) {
  return Boolean(token)
    && token.pos === '助詞'
    && token.pos_detail_1 === '接続助詞'
    && (token.basic_form === 'て' || token.basic_form === 'で');
}

// Whether tokens[index] only inflects the word before it: an auxiliary (た,
// ます, ない, です), the te/de conjunction, an auxiliary verb right after it
// (いる, しまう, もらう) or a contraction of one (ちゃう), or a passive or
// causative suffix (れる, させる) that is itself inflected further. A
// non-independent verb not after て (じゃれ合う) builds a compound, and a
// suffix ending the selection (読み聞かせ) builds a noun: both are words.
function isInflectionTail(tokens, index) {
  const token = tokens[index];
  if (token.pos === '助動詞') return true;
  if (token.pos === '助詞') return isTeConjunction(token);
  if (token.pos !== '動詞') return false;
  if (token.pos_detail_1 === '非自立') {
    return isTeConjunction(tokens[index - 1]) || CONTRACTED_AUXILIARY_VERBS.has(token.basic_form);
  }
  if (token.pos_detail_1 === '接尾') return index < tokens.length - 1;
  return false;
}

// Dictionary forms for a selection that ends in an inflected word, so that
// 落ち着いて, 乱れています and 体を動かして find 落ち着く, 乱れる and
// 体を動かす. Words before the inflected one are kept as written. A passive or
// causative keeps its voice first (言われて -> 言われる, 言う), a noun used
// with する also yields the bare noun (受診しました -> 受診する, 受診), and a
// na-adjective followed only by auxiliaries yields its stem (活発な -> 活発).
// Anything else after the head word (a noun, a case particle) means the
// selection is not one inflected word, and no form is derived.
function dictionaryForms(tokens) {
  let head = tokens.length - 1;
  while (head > 0 && isInflectionTail(tokens, head)) head -= 1;
  if (head === tokens.length - 1) return [];
  const token = tokens[head];
  const prefix = tokens.slice(0, head).map((item) => item.surface_form).join('');
  if (token.pos === '動詞' || token.pos === '形容詞') {
    const basic = normalizeSurface(token.basic_form);
    if (!basic || basic === '*') return [];
    const forms = [];
    const suffix = tokens[head + 1];
    if (suffix.pos === '動詞' && suffix.pos_detail_1 === '接尾' && suffix.basic_form && suffix.basic_form !== '*') {
      forms.push(`${prefix}${token.surface_form}${suffix.basic_form}`);
    }
    forms.push(`${prefix}${basic}`);
    if (
      basic === 'する'
      && head === 1
      && tokens[0].pos === '名詞'
      && (tokens[0].pos_detail_1 === 'サ変接続' || tokens[0].pos_detail_1 === '形容動詞語幹')
    ) forms.push(prefix);
    return forms;
  }
  if (
    token.pos === '名詞'
    && token.pos_detail_1 === '形容動詞語幹'
    && tokens.slice(head + 1).every((item) => item.pos === '助動詞')
  ) return [`${prefix}${token.surface_form}`];
  return [];
}

// The narrower rule that card and textbook sources keep: a verb followed only
// by auxiliaries (食べた -> 食べる).
function isVerbWithAuxiliaries(tokens) {
  return tokens[0].pos === '動詞' && tokens.slice(1).every((token) => token.pos === '助動詞');
}

async function normalizeJapanese(value, { inflectedPhrases = true } = {}) {
  const surface = normalizeSurface(value);
  const result = { canonicalForm: surface, normalizedForm: surface, aliases: [surface] };
  if (!surface) return result;
  try {
    const tokens = (await analyzeJapaneseTokens(surface)).filter((token) => (
      String(token.surface_form || '').trim()
    ));
    if (tokens.length === 1 && normalizeSurface(tokens[0].surface_form) === surface) {
      const basic = normalizeSurface(tokens[0].basic_form);
      if (basic && basic !== '*') {
        result.canonicalForm = basic;
        result.normalizedForm = basic;
        result.aliases = [...new Set([surface, basic])];
      }
    } else if (tokens.length > 1 && (inflectedPhrases || isVerbWithAuxiliaries(tokens))) {
      // The selection as written stays the first alias, so an entry stored
      // for the exact phrase still wins over its dictionary form.
      const forms = dictionaryForms(tokens)
        .map((form) => normalizeSurface(form))
        .filter((form) => form && form !== surface);
      if (forms.length) {
        result.canonicalForm = forms[0];
        result.normalizedForm = forms[0];
        result.aliases = [...new Set([surface, ...forms])];
      }
    }
  } catch (_error) {
    // Lookup remains available with exact surface matching when the analyzer is unavailable.
  }
  return result;
}

async function normalizeTerm(value, language, options = {}) {
  const surface = normalizeSurface(value);
  if (language === 'en') {
    const aliases = englishAliases(surface);
    return {
      canonicalForm: aliases[0] || surface,
      normalizedForm: aliases[0] || surface,
      aliases,
    };
  }
  return normalizeJapanese(surface, options);
}

module.exports = {
  englishAliases,
  normalizeSurface,
  normalizeTerm,
};
