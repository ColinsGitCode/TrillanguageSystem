'use strict';

function correctionError(code, message, status = 422) {
  const error = new Error(message);
  error.code = code;
  error.status = status;
  return error;
}

function codePointSlice(value, start, end) {
  return Array.from(String(value || '')).slice(start, end).join('');
}

function acceptedReading(payload) {
  const readingHiragana = String(payload.readingHiragana || '').trim();
  if (!readingHiragana) {
    throw correctionError('PRONUNCIATION_READING_REQUIRED', 'readingHiragana is required for this correction');
  }
  return {
    readingRaw: String(payload.readingRaw || readingHiragana).trim(),
    readingHiragana,
  };
}

function manualToken(token, overrides = {}) {
  return {
    ...token,
    ...overrides,
    source: 'manual',
    ruleVersion: 'manual-v1',
    evidence: { ...(token.evidence || {}), correction: true },
  };
}

function buildCorrection(tokens, payload, plainText) {
  const eventType = String(payload.eventType || '');
  const supported = new Set(['reading', 'boundary', 'resolve', 'reject', 'split', 'merge']);
  if (!supported.has(eventType)) {
    throw correctionError('PRONUNCIATION_EVENT_TYPE_INVALID', 'Unsupported pronunciation correction event type', 400);
  }
  const tokenIndex = tokens.findIndex((token) => token.tokenKey === payload.tokenKey);
  if (tokenIndex < 0) {
    throw correctionError('PRONUNCIATION_TOKEN_NOT_FOUND', 'Pronunciation token not found', 404);
  }
  const token = tokens[tokenIndex];

  if (eventType === 'reading' || eventType === 'resolve') {
    const reading = acceptedReading(payload);
    const body = { tokenKey: token.tokenKey, ...reading, status: 'accepted' };
    return {
      body,
      tokens: tokens.map((item, index) => index === tokenIndex
        ? manualToken(item, { ...reading, status: 'accepted' })
        : item),
    };
  }

  if (eventType === 'reject') {
    const body = { tokenKey: token.tokenKey, status: 'rejected' };
    return {
      body,
      tokens: tokens.map((item, index) => index === tokenIndex
        ? manualToken(item, { status: 'rejected' })
        : item),
    };
  }

  if (eventType === 'boundary') {
    const startCodePoint = Number(payload.startCodePoint);
    const endCodePoint = Number(payload.endCodePoint);
    const length = Array.from(plainText).length;
    if (!Number.isInteger(startCodePoint) || !Number.isInteger(endCodePoint)
      || startCodePoint < 0 || endCodePoint <= startCodePoint || endCodePoint > length) {
      throw correctionError('PRONUNCIATION_BOUNDARY_INVALID', 'Boundary must be a valid non-empty range in the pronunciation source');
    }
    const surface = codePointSlice(plainText, startCodePoint, endCodePoint);
    if (tokens.some((item, index) => index !== tokenIndex
      && startCodePoint < item.endCodePoint && item.startCodePoint < endCodePoint)) {
      throw correctionError('PRONUNCIATION_BOUNDARY_INVALID', 'Boundary overlaps another pronunciation token');
    }
    const body = { tokenKey: token.tokenKey, startCodePoint, endCodePoint, surface };
    return {
      body,
      tokens: tokens.map((item, index) => index === tokenIndex
        ? manualToken(item, { startCodePoint, endCodePoint, surface })
        : item),
    };
  }

  if (eventType === 'split') {
    const parts = Array.isArray(payload.parts) ? payload.parts : [];
    if (parts.length < 2) {
      throw correctionError('PRONUNCIATION_SPLIT_INVALID', 'Split requires at least two parts');
    }
    const normalizedParts = parts.map((part, index) => {
      const startCodePoint = Number(part.startCodePoint);
      const endCodePoint = Number(part.endCodePoint);
      const surface = codePointSlice(plainText, startCodePoint, endCodePoint);
      if (!Number.isInteger(startCodePoint) || !Number.isInteger(endCodePoint)
        || endCodePoint <= startCodePoint || surface !== String(part.surface || surface)) {
        throw correctionError('PRONUNCIATION_SPLIT_INVALID', 'Each split part must match its source range');
      }
      return {
        tokenKey: String(part.tokenKey || `${token.tokenKey}:split:${index + 1}`),
        surface,
        startCodePoint,
        endCodePoint,
        readingRaw: String(part.readingRaw || part.readingHiragana || '').trim() || null,
        readingHiragana: String(part.readingHiragana || '').trim() || null,
      };
    });
    if (normalizedParts[0].startCodePoint !== token.startCodePoint
      || normalizedParts.at(-1).endCodePoint !== token.endCodePoint
      || normalizedParts.some((part, index) => index > 0 && normalizedParts[index - 1].endCodePoint !== part.startCodePoint)
      || new Set(normalizedParts.map((part) => part.tokenKey)).size !== normalizedParts.length) {
      throw correctionError('PRONUNCIATION_SPLIT_INVALID', 'Split parts must uniquely and contiguously cover the original token');
    }
    const existingKeys = new Set(tokens.filter((_, index) => index !== tokenIndex).map((item) => item.tokenKey));
    if (normalizedParts.some((part) => existingKeys.has(part.tokenKey))) {
      throw correctionError('PRONUNCIATION_SPLIT_INVALID', 'Split token keys must not conflict with existing tokens');
    }
    const replacements = normalizedParts.map((part) => manualToken(token, {
      ...part,
      id: undefined,
      documentId: undefined,
      status: part.readingHiragana ? 'accepted' : 'unresolved',
      unitKind: 'component',
      components: [{ tokenKey: token.tokenKey, surface: token.surface }],
    }));
    const nextTokens = [...tokens.slice(0, tokenIndex), ...replacements, ...tokens.slice(tokenIndex + 1)];
    return { body: { tokenKey: token.tokenKey, parts: normalizedParts }, tokens: nextTokens };
  }

  const tokenKeys = Array.isArray(payload.tokenKeys) ? payload.tokenKeys.map(String) : [];
  if (tokenKeys.length < 2 || !tokenKeys.includes(token.tokenKey) || new Set(tokenKeys).size !== tokenKeys.length) {
    throw correctionError('PRONUNCIATION_MERGE_INVALID', 'Merge requires at least two unique token keys including tokenKey');
  }
  const selected = tokenKeys.map((key) => tokens.find((item) => item.tokenKey === key));
  if (selected.some((item) => !item)) {
    throw correctionError('PRONUNCIATION_TOKEN_NOT_FOUND', 'A pronunciation token selected for merge was not found', 404);
  }
  selected.sort((left, right) => left.startCodePoint - right.startCodePoint);
  if (selected.some((item, index) => index > 0 && selected[index - 1].endCodePoint !== item.startCodePoint)) {
    throw correctionError('PRONUNCIATION_MERGE_INVALID', 'Merged tokens must be contiguous');
  }
  const startCodePoint = selected[0].startCodePoint;
  const endCodePoint = selected.at(-1).endCodePoint;
  const surface = codePointSlice(plainText, startCodePoint, endCodePoint);
  const readingHiragana = String(payload.readingHiragana || '').trim() || selected.map((item) => item.readingHiragana || '').join('') || null;
  const readingRaw = String(payload.readingRaw || '').trim() || selected.map((item) => item.readingRaw || '').join('') || readingHiragana;
  const merged = manualToken(token, {
    tokenKey: String(payload.mergedTokenKey || token.tokenKey),
    surface,
    startCodePoint,
    endCodePoint,
    readingRaw,
    readingHiragana,
    status: readingHiragana ? 'accepted' : 'unresolved',
    unitKind: 'word',
    components: selected.map((item) => ({ tokenKey: item.tokenKey, surface: item.surface })),
  });
  const selectedKeys = new Set(tokenKeys);
  if (tokens.some((item) => !selectedKeys.has(item.tokenKey) && item.tokenKey === merged.tokenKey)) {
    throw correctionError('PRONUNCIATION_MERGE_INVALID', 'Merged token key conflicts with an existing token');
  }
  const nextTokens = tokens.filter((item) => !selectedKeys.has(item.tokenKey));
  nextTokens.push(merged);
  return {
    body: { tokenKey: token.tokenKey, tokenKeys: selected.map((item) => item.tokenKey), mergedTokenKey: merged.tokenKey, surface, readingRaw, readingHiragana },
    tokens: nextTokens,
  };
}

function correctionRequestBody(payload) {
  const eventType = String(payload.eventType || '');
  const body = { eventType, tokenKey: String(payload.tokenKey || '') };
  if (payload.readingRaw !== undefined) body.readingRaw = String(payload.readingRaw || '');
  if (payload.readingHiragana !== undefined) body.readingHiragana = String(payload.readingHiragana || '');
  if (payload.status !== undefined) body.status = String(payload.status || '');
  if (payload.startCodePoint !== undefined) body.startCodePoint = Number(payload.startCodePoint);
  if (payload.endCodePoint !== undefined) body.endCodePoint = Number(payload.endCodePoint);
  if (Array.isArray(payload.parts)) body.parts = payload.parts;
  if (Array.isArray(payload.tokenKeys)) body.tokenKeys = payload.tokenKeys.map(String);
  if (payload.mergedTokenKey !== undefined) body.mergedTokenKey = String(payload.mergedTokenKey || '');
  return body;
}

module.exports = {
  correctionError,
  buildCorrection,
  correctionRequestBody,
};
