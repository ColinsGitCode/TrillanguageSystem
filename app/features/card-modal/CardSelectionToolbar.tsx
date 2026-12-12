import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Copy, Eraser } from 'lucide-react';
import type { AnnotationColor } from '../../lib/cards/cards-api';
import type { CardType } from '../../lib/cards/types';
import type { CardTextSelection } from './selection';
import { useSelectionScope, type ApplySelectionScope } from './useSelectionScope';
import { handleToolbarKeyDown, preserveSelectionOutsideActions, useToolbarViewportClamp } from './selection-toolbar';
import { useSelectionHighlight } from './useSelectionHighlight';
import { useToolbarNavigation } from './useToolbarNavigation';
import { loadExtraControls, loadMenuActions, loadVoice, loadGlossary } from './useSelectionPreload';

const DeferredSelectionMoreActions = lazy(() => loadExtraControls().then((m) => ({ default: m.SelectionMoreActions })));
const DeferredSelectionScopeControls = lazy(() => loadExtraControls().then((m) => ({ default: m.SelectionScopeControls })));
const DeferredSelectionHighlightAction = lazy(() => loadMenuActions().then((m) => ({ default: m.SelectionHighlightAction })));
const DeferredSelectionGenerateAction = lazy(() => loadMenuActions().then((m) => ({ default: m.SelectionGenerateAction })));
const DeferredSelectionTtsControls = lazy(async () => {
  const module = await loadVoice();
  return { default: module.SelectionTtsControls };
});
const DeferredSelectionGlossaryInline = lazy(async () => {
  const module = await loadGlossary();
  return { default: module.SelectionGlossaryInline };
});

type Props = {
  toolbar: CardTextSelection;
  contentRef: RefObject<HTMLDivElement | null>;
  lookupTriggerRef: RefObject<HTMLButtonElement | null>;
  displayTitle: string;
  generationId: number | null;
  readOnly: boolean;
  annotationMode: string;
  isSavingAnnotation: boolean;
  saveHighlight: (color: AnnotationColor) => Promise<void>;
  removeHighlight: () => Promise<void>;
  openNote: () => void;
  openKnowledgeLookup: () => void;
  onPronunciation: (key: string | null) => void;
  generating: boolean;
  onGenerate?: (type: CardType) => void;
  applySelectionScope: ApplySelectionScope;
  showToast: (message: string) => void;
};

export function CardSelectionToolbar({
  toolbar, contentRef, lookupTriggerRef, displayTitle, generationId, readOnly,
  annotationMode, isSavingAnnotation, saveHighlight, removeHighlight,
  openNote, openKnowledgeLookup, onPronunciation, generating, onGenerate, applySelectionScope, showToast,
}: Props) {
  const [detailHost, setDetailHost] = useState<HTMLDivElement | null>(null);
  const [previewExpanded, setPreviewExpanded] = useState(false);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const toolbarFirstActionRef = useRef<HTMLButtonElement>(null);
  const changeSelectionScope = useSelectionScope(toolbar, applySelectionScope, showToast);
  const visibleRange = useSelectionHighlight(toolbar);
  const position = useToolbarViewportClamp(visibleRange, toolbar.annotationId, toolbarRef, contentRef);
  useToolbarNavigation(toolbarRef, true, true);

  useEffect(() => setPreviewExpanded(false), [toolbar.phrase]);

  // The first action may mount later than the toolbar's Suspense fallback.
  const focusPending = useRef(false);
  const focusFirstAction = (node: HTMLButtonElement | null) => {
    toolbarFirstActionRef.current = node;
    if (node && focusPending.current) {
      focusPending.current = false;
      node.focus({ preventScroll: true });
    }
  };
  useLayoutEffect(() => {
    focusPending.current = toolbar.focusToolbar;
    focusFirstAction(toolbarFirstActionRef.current);
  }, [toolbar]);

  const copySelectedText = async () => {
    const text = toolbar.phrase;
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      showToast('选区已复制');
    } catch {
      showToast('无法访问剪贴板，请检查浏览器权限');
    }
  };

  return (
    <div
      ref={toolbarRef}
      className="card-selection-toolbar"
      data-testid="card-selection-toolbar"
      data-placement={position.placeBelow ? 'below' : 'above'}
      style={{ top: position.top, left: position.left }}
      role="toolbar"
      aria-label="选区操作"
      onMouseDown={preserveSelectionOutsideActions}
      onKeyDown={handleToolbarKeyDown}
    >
      <div className="csa-context-row" data-testid="card-selection-context-row">
        <output
          className={`csa-selection-preview${previewExpanded ? ' is-expanded' : ''}`}
          data-testid="card-selection-preview"
          title={toolbar.phrase}
        >
          <span>已选</span>
          <strong tabIndex={previewExpanded ? 0 : undefined}>{toolbar.phrase}</strong>
          {toolbar.phrase.length > 16 && <button type="button" aria-expanded={previewExpanded}
            onClick={() => setPreviewExpanded((value) => !value)}>{previewExpanded ? '收起全文' : '展开选区全文'}</button>}
        </output>
        <div className="csa-gloss-slot">
          <Suspense fallback={<span className="csa-gloss is-muted" role="status">正在载入本地释义…</span>}>
            <DeferredSelectionGlossaryInline
              key={toolbar.occurrence}
              detailHost={detailHost}
              readOnly={readOnly}
              onNote={openNote}
              onKnowledge={openKnowledgeLookup}
              phrase={toolbar.phrase}
              language={toolbar.language}
              generationId={generationId ? Number(generationId) : null}
              contextLabel={displayTitle}
              contextText={toolbar.contextText}
              readingHint={toolbar.pronunciationToken?.readingHiragana || null}
              onToast={showToast}
            />
          </Suspense>
        </div>
      </div>
      <Suspense fallback={<span role="status">正在载入选区操作…</span>}><div className="csa-action-row" data-testid="card-selection-action-row">
        <div className="csa-action-tabs">
          {!readOnly && <DeferredSelectionHighlightAction key={toolbar.occurrence} showToast={showToast}
            toolbarFirstActionRef={focusFirstAction} annotationMode={annotationMode} isSavingAnnotation={isSavingAnnotation}
            annotationId={toolbar.annotationId} saveHighlight={saveHighlight} />}
          {!readOnly && toolbar.annotationId && (
            <button
              type="button"
              className="csa-icon-action csa-remove-highlight"
              aria-label="取消标记"
              title="取消标记"
              disabled={isSavingAnnotation}
              onClick={() => void removeHighlight()}
            >
              <Eraser aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            className="csa-icon-action"
            ref={readOnly ? focusFirstAction : undefined}
            aria-label="复制选区"
            title="复制选区"
            onClick={() => void copySelectedText()}
          >
            <Copy aria-hidden="true" />复制
          </button>
          <Suspense fallback={<span className="csa-tool-loading" aria-label="正在载入朗读工具" />}>
            <DeferredSelectionTtsControls occurrence={toolbar.occurrence} phrase={toolbar.phrase} languageHint={toolbar.language} feedbackHost={detailHost} />
          </Suspense>
          <Suspense fallback={null}><DeferredSelectionMoreActions key={toolbar.occurrence} showToast={showToast}
            hasPronunciation={Boolean(toolbar.pronunciationToken)} readOnly={readOnly}
            triggerRef={lookupTriggerRef} onKnowledge={openKnowledgeLookup} onNote={openNote}
            onPronunciation={() => onPronunciation(toolbar.pronunciationToken?.tokenKey || null)} /></Suspense>
        </div>
        {onGenerate && <div className="csa-primary-actions">
          <DeferredSelectionGenerateAction key={toolbar.occurrence} showToast={showToast}
            pending={generating} onGenerate={onGenerate} />
        </div>}
      </div>
      </Suspense>
      {!toolbar.annotationId && <Suspense fallback={null}><DeferredSelectionScopeControls value={toolbar.scope} onChange={(scope) => void changeSelectionScope(scope)} /></Suspense>}
      <div ref={setDetailHost} />
    </div>
  );
}
