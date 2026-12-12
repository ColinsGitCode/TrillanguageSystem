import { lazy, Suspense, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Languages } from 'lucide-react';
import { useSelectionGlossary, type GlossarySelection } from './useSelectionGlossary';

const Details = lazy(() => import('./SelectionGlossaryDetails').then(m => ({ default: m.SelectionGlossaryDetails })));

type Props = GlossarySelection & {
  contextLabel: string;
  onToast: (message: string) => void;
  detailHost: HTMLDivElement | null;
  readOnly: boolean;
  onNote: () => void;
  onKnowledge: () => void;
};

const CONFIDENCE_LABEL = {
  high: '高可信',
  medium: '需核对',
  low: '待确认',
} as const;

export function SelectionGlossaryInline({ detailHost, ...props }: Props) {
  const [details, setDetails] = useState<'unopened' | 'open' | 'closed'>('unopened');
  const expanded = details === 'open';
  const triggerRef = useRef<HTMLButtonElement>(null);
  const glossary = useSelectionGlossary(props);
  const { activeGloss, lookupQuery } = glossary;
  const closeDetails = () => {
    setDetails('closed');
    triggerRef.current?.focus({ preventScroll: true });
  };
  const summary = !props.language ? '请先确认英语或日语'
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
        onClick={() => setDetails(expanded ? 'closed' : 'open')}
        onKeyDown={event => {
          if (expanded && event.key === 'Escape' && !event.nativeEvent.isComposing) {
            event.preventDefault();
            event.stopPropagation();
            closeDetails();
          }
        }}>
        释义详情 <ChevronDown aria-hidden="true" style={{ transform: expanded ? 'rotate(180deg)' : undefined }} />
      </button>
    </span>
    {/* Keep the editor alive after its first open, but never across selections. */}
    {details !== 'unopened' && detailHost && createPortal(
      <Suspense fallback={expanded && <span role="status">正在载入释义详情…</span>}>
        <Details {...props} glossary={glossary} expanded={expanded} closeDetails={closeDetails} />
      </Suspense>, detailHost)}
  </>;
}
