import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Languages, Sparkles } from 'lucide-react';
import { useSelectionGlossary, type GlossarySelection } from './useSelectionGlossary';
import { useGlossaryEditor } from './useGlossaryEditor';

type Props = GlossarySelection & {
  contextLabel: string;
  onToast: (message: string) => void;
  detailHost: HTMLDivElement | null;
  readOnly: boolean;
  onNote: () => void;
  onKnowledge: () => void;
};

const SOURCE_LABEL = {
  'current-card': '本卡片',
  textbook: '教材确认',
  manual: '本地词库',
  'llm-confirmed': '人工确认',
  imported: '本地导入',
  'history-card': '历史卡片',
  dictionary: '本地词典',
} as const;

const CONFIDENCE_LABEL = {
  high: '高可信',
  medium: '需核对',
  low: '待确认',
} as const;

export function SelectionGlossaryInline({
  phrase,
  language,
  generationId,
  contextLabel,
  contextText,
  readingHint,
  onToast,
  detailHost,
  readOnly,
  onNote,
  onKnowledge,
}: Props) {
  const [expanded, setExpanded] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const correctionRef = useRef<HTMLButtonElement>(null);
  const {
    lookupQuery, choices, choiceIndex, activeGloss, choose, resetChoice, recordCorrection,
    canExplain, explain, explainBusy, explainError, explanation,
  } = useSelectionGlossary({ phrase, language, generationId, contextText, readingHint });
  const editor = useGlossaryEditor({
    phrase, language, contextLabel, contextText, readingHint, readOnly, onToast, onSaved: resetChoice,
    restoreFocus: () => window.requestAnimationFrame(() => correctionRef.current?.focus({ preventScroll: true })),
  });
  const { draft, busy } = editor;
  const source = activeGloss ? activeGloss.sourceDetail || SOURCE_LABEL[activeGloss.sourceKind] : '';
  const closeDetails = () => {
    setExpanded(false);
    triggerRef.current?.focus({ preventScroll: true });
  };
  const summary = !language ? '请先确认英语或日语'
    : lookupQuery.isPending ? '正在查本地释义…'
      : lookupQuery.isError ? '本地释义暂不可用'
        : activeGloss?.zhGloss || '暂无本地释义';

  return <>
    <span className="csa-gloss csa-gloss-compact">
      <Languages aria-hidden="true" />
      <strong title={summary}>{summary}</strong>
      {activeGloss && <small className="csa-gloss-confidence" data-confidence={activeGloss.confidence}>
        {CONFIDENCE_LABEL[activeGloss.confidence]}
      </small>}
      <button ref={triggerRef} type="button" className="csa-gloss-menu-trigger"
        aria-label="打开释义选项" aria-expanded={expanded} aria-controls="selection-reading-details"
        onClick={() => setExpanded(!expanded)}>
        释义详情 <ChevronDown aria-hidden="true" style={{ transform: expanded ? 'rotate(180deg)' : undefined }} />
      </button>
    </span>
    {expanded && detailHost && createPortal(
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
      </section>, detailHost)}
  </>;
}
