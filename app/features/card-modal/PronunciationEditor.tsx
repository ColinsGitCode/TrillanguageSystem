import { useState } from 'react';
import { ApiError } from '../../lib/api/client';
import type { PronunciationDocument } from '../../lib/cards/cards-api';
import type { PronunciationToken } from '../../lib/pronunciation/pronunciation-overlay';
import type { PronunciationForeignOrigin } from '../../lib/pronunciation/pronunciation-token-details';
import { useOriginEdit, useReadingCorrection } from './useCardPronunciation';

type Props = {
  token: PronunciationToken;
  document?: PronunciationDocument;
  generationId: number | null;
  readOnly: boolean;
  foreignOrigin: PronunciationForeignOrigin | null;
  needsOrigin: boolean;
  onSaved: () => void;
  onToast: (message: string) => void;
};

function originMessage(error: unknown, deciding: boolean) {
  if (!error) return '';
  const conflict = error instanceof ApiError && error.status === 409;
  if (deciding) return conflict ? '这个候选已在其它页面处理，请重新打开。' : '外语来源处理失败，请重试。';
  return conflict ? '卡片内容或来源已变化，请重新打开后再更正。' : '外语原词保存失败，请检查输入后重试。';
}

export function PronunciationEditor({
  token, document, generationId, readOnly, foreignOrigin, needsOrigin, onSaved, onToast,
}: Props) {
  const [correctionReading, setCorrectionReading] = useState(token.readingHiragana || '');
  const [originTerm, setOriginTerm] = useState('');
  const correction = useReadingCorrection();
  const origin = useOriginEdit(generationId);
  const originBusy = origin.isPending;
  const originError = originMessage(origin.error, Boolean(origin.variables && 'proposalId' in origin.variables));
  const proposalId = foreignOrigin?.tier === 'pending' ? foreignOrigin.proposalId : null;
  const canCorrect = !readOnly && Boolean(generationId && document?.persisted);

  function decideOrigin(decision: 'accept' | 'reject') {
    if (readOnly || !generationId || proposalId == null || originBusy) return;
    origin.mutate({ proposalId, decision }, { onSuccess: onSaved });
  }

  function saveOriginCorrection() {
    if (readOnly || !generationId || !document?.sourceContentHash || !originTerm.trim() || originBusy) return;
    origin.mutate({
      targetKind: 'generation', targetId: generationId, sourceContentHash: document.sourceContentHash,
      surface: token.surface, startCodePoint: token.startCodePoint, endCodePoint: token.endCodePoint,
      originTerm: originTerm.trim(),
    }, { onSuccess: onSaved });
  }

  function saveCorrection() {
    if (!canCorrect || !generationId || !document || !correctionReading.trim() || correction.isPending) return;
    correction.mutate({
      targetId: generationId,
      tokenKey: token.tokenKey,
      eventKey: `pronunciation:${document.id}:${document.revision}:${token.tokenKey}:${crypto.randomUUID()}`,
      eventType: 'reading',
      expectedRevision: document.revision,
      readingRaw: correctionReading.trim(),
      readingHiragana: correctionReading.trim(),
      status: 'accepted',
    }, {
      onSuccess: () => {
        onSaved();
        onToast('读音修正已保存');
      },
      onError: error => onToast(error instanceof ApiError && error.status === 409
        ? '读音已被其它页面修改，请重新打开' : '读音修正失败，请重试'),
    });
  }

  return (
    <>
      {!readOnly && (foreignOrigin || needsOrigin) && (
        <div className="pronunciation-origin-review" data-testid="pronunciation-origin-review">
          {proposalId != null && (
            <div className="pronunciation-popover-actions is-adjudication">
              <button
                type="button"
                className="is-primary"
                data-testid="origin-accept"
                disabled={originBusy}
                onClick={() => decideOrigin('accept')}
              >接受</button>
              <button
                type="button"
                data-testid="origin-reject"
                disabled={originBusy}
                onClick={() => decideOrigin('reject')}
              >不对</button>
            </div>
          )}
          {/* Available for every tier, including curated: without it the top
              of the priority ladder would be unreachable and a wrong curated
              entry could never be overridden. */}
          <div className="pronunciation-correction">
            <label htmlFor="pronunciation-origin-term">
              {foreignOrigin ? '更正外语原词' : '补充外语原词'}
            </label>
            <div>
              <input
                id="pronunciation-origin-term"
                data-testid="origin-term-input"
                value={originTerm}
                onChange={(event) => setOriginTerm(event.target.value)}
                placeholder={foreignOrigin?.term || '例如：software'}
                disabled={originBusy}
              />
              <button
                type="button"
                data-testid="origin-correct"
                disabled={originBusy || !originTerm.trim()}
                onClick={saveOriginCorrection}
              >{originBusy ? '保存中…' : '保存'}</button>
            </div>
            <small>人工确认的来源优先于精选词典，且不改写卡片正文。</small>
          </div>
          {originError && (
            <p className="pronunciation-origin-error" role="alert" data-testid="origin-error">
              {originError}
            </p>
          )}
        </div>
      )}
      <div className="pronunciation-popover-meta">
        <span>{token.unitKind === 'word' ? '词语' : '单字/词素'}</span>
        <span>{token.source === 'manual' ? '人工确认' : token.source === 'dictionary' ? '词典' : '分析器'}</span>
      </div>
      <div className="pronunciation-correction">
        <label htmlFor="pronunciation-correction-reading">修正平假名</label>
        <div>
          <input
            id="pronunciation-correction-reading" value={correctionReading}
            onChange={event => setCorrectionReading(event.target.value)}
            inputMode="text" placeholder="例如：きんむひょう" disabled={!canCorrect}
          />
          <button type="button" disabled={!canCorrect || correction.isPending || !correctionReading.trim()} onClick={saveCorrection}>
            {correction.isPending ? '保存中…' : '保存'}
          </button>
        </div>
        <small>{document?.persisted === false ? '历史卡当前使用只读临时注音；完成受控迁移后才可纠音。' : '只修正读音数据，不改写卡片正文。'}</small>
      </div>
    </>
  );
}
