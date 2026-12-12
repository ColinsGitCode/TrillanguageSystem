import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Sparkles } from 'lucide-react';
import { localGlossaryApi } from './local-glossary';
import { useGlossaryEditor } from './useGlossaryEditor';
import type { GlossarySelection, useSelectionGlossary } from './useSelectionGlossary';

const SOURCE_LABEL = {
  'current-card': '本卡片',
  textbook: '教材确认',
  manual: '本地词库',
  'llm-confirmed': '人工确认',
  imported: '本地导入',
  'history-card': '历史卡片',
  dictionary: '本地词典',
} as const;

function useGlossaryExplanation({ phrase, language, contextText }: GlossarySelection) {
  const requestRef = useRef<AbortController | null>(null);
  const [explanation, setExplanation] = useState('');
  const [explainBusy, setExplainBusy] = useState(false);
  const [explainError, setExplainError] = useState('');
  const capabilityQuery = useQuery({ queryKey: ['glossary-capabilities'], queryFn: localGlossaryApi.capabilities, staleTime: 30_000, retry: false });
  useEffect(() => () => requestRef.current?.abort(), []);
  const explain = async () => {
    if (!language || explainBusy) return;
    const controller = new AbortController();
    requestRef.current?.abort();
    requestRef.current = controller;
    setExplainBusy(true);
    setExplainError('');
    try {
      const result = await localGlossaryApi.explain({ text: phrase, language, context: contextText }, controller.signal);
      if (!controller.signal.aborted) setExplanation(result.explanation);
    } catch {
      if (!controller.signal.aborted) setExplainError('解释暂不可用，请重试');
    } finally {
      if (!controller.signal.aborted) setExplainBusy(false);
    }
  };

  return { canExplain: Boolean(capabilityQuery.data?.contextExplanation), explain, explainBusy, explainError, explanation };
}

type Props = GlossarySelection & {
  contextLabel: string;
  onToast: (message: string) => void;
  glossary: ReturnType<typeof useSelectionGlossary>;
  expanded: boolean;
  closeDetails: () => void;
  readOnly: boolean;
  onNote: () => void;
  onKnowledge: () => void;
};

export function SelectionGlossaryDetails(props: Props) {
  const {
    phrase, language, contextLabel, contextText, readingHint, readOnly, onToast, onNote, onKnowledge,
    glossary, expanded, closeDetails,
  } = props;
  const { choices, choiceIndex, activeGloss, choose, resetChoice, recordCorrection } = glossary;
  const { canExplain, explain, explainBusy, explainError, explanation } = useGlossaryExplanation(props);
  const correctionRef = useRef<HTMLButtonElement>(null);
  const editor = useGlossaryEditor({
    phrase, language, contextLabel, contextText, readingHint, readOnly, onToast, onSaved: resetChoice,
    restoreFocus: () => window.requestAnimationFrame(() => correctionRef.current?.focus({ preventScroll: true })),
  });
  const { draft, busy } = editor;
  const source = activeGloss ? activeGloss.sourceDetail || SOURCE_LABEL[activeGloss.sourceKind] : '';
  if (!expanded) return null;
  return (
    <section className="csa-reading-details" id="selection-reading-details" aria-label="释义详情"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
        event.preventDefault(); event.stopPropagation();
        if (draft) {
          if (!busy) editor.dismiss();
        } else closeDetails();
      }}>
      <header><strong>{phrase}</strong><small>{[activeGloss?.partOfSpeech, source].filter(Boolean).join(' · ')}</small>
        <button type="button" onClick={closeDetails} aria-label="收起释义详情">收起</button></header>
      {activeGloss?.confidence === 'low' && <p className="csa-confidence-explanation">
        {source.includes('桥接') ? '经英文桥接，当前句子中的词义有待确认。' : '此释义可信度较低，请结合当前句子核对。'}
      </p>}
      <div className="csa-context-detail"><small>当前语境</small><blockquote>{contextText || phrase}</blockquote>
        <button type="button" disabled={!language || explainBusy || !canExplain}
          onClick={() => void explain()}><Sparkles aria-hidden="true" />{explainBusy ? '正在解释…' : '解释此处用法'}</button>
        <small>{canExplain ? 'AI · 点击后生成' : 'AI 解释暂未启用'}</small>
        {explainError && <p role="alert">{explainError}</p>}
        {explanation && <p className="csa-context-answer" role="status"><small>AI 解释 · 仅供参考</small>{explanation}</p>}
      </div>
      {choices.length > 0 && <fieldset className="csa-candidates" disabled={Boolean(draft) || busy}><legend>候选释义</legend>
        {choices.map((choice, index) => <label key={index} title={choice.sourceDetail || SOURCE_LABEL[choice.sourceKind]}>
          <input type="radio" name="selection-gloss-choice" checked={choiceIndex === index}
            onChange={() => choose(index)} />{choice.zhGloss}
        </label>)}
      </fieldset>}
      {draft && <div className="csa-reading-editor">
        <label>中文释义<input aria-label="中文释义" autoFocus value={draft.text} maxLength={120}
          disabled={busy} onChange={(event) => editor.change(event.target.value)} /></label>
        <small>保存到本地词库，之后查词优先使用；仅记录此处理解请使用笔记。</small>
        {draft.kind === 'proposal' && <p>{draft.proposal.explanation}</p>}
        <button type="button" disabled={busy || !draft.text.trim()} aria-label="保存中文释义" onClick={editor.submit}>保存释义</button>
        <button type="button" disabled={busy} onClick={editor.cancel}>取消</button>
      </div>}
      <footer>
        {!readOnly && language && <button ref={correctionRef} type="button" disabled={Boolean(draft) || busy}
          onClick={() => editor.begin(activeGloss, recordCorrection)}>纠正释义</button>}
        {!activeGloss && !readOnly && language && <button type="button" disabled={Boolean(draft) || busy || !canExplain}
          onClick={editor.requestProposal}>AI 释义候选</button>}
        {!readOnly && <button type="button" onClick={onNote}>记笔记</button>}
        <button type="button" onClick={onKnowledge}>查知识点</button>
      </footer>
    </section>
  );
}
