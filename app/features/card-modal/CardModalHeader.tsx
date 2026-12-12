import { lazy, Suspense, useRef } from 'react';
import { EyeOff, Highlighter, Languages, X } from 'lucide-react';
import { PracticeEntry } from '../practice/PracticeEntry';
import { CardMoreMenu } from './CardMoreMenu';
import { CARD_TYPE_LABEL } from './card-modal-model';
import type { useCardSource } from './useCardSource';
import type { useCardReadingView } from './useCardReadingView';

const DeferredLessonMarkButton = lazy(() => import('./LessonCardParts').then((m) => ({ default: m.LessonMarkButton })));
const DeferredManualTagBar = lazy(async () => {
  const module = await import('../manual-tags/ManualTagBar');
  return { default: module.ManualTagBar };
});

export type CardTab = 'content' | 'intel';

export function useCardHeaderRefs() {
  const titleRef = useRef<HTMLHeadingElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const markRef = useRef<HTMLButtonElement>(null);
  return { titleRef, closeRef, moreRef, markRef };
}

type Props = {
  refs: ReturnType<typeof useCardHeaderRefs>;
  source: Pick<ReturnType<typeof useCardSource>,
    'lesson' | 'libraryCard' | 'displayTitle' | 'lessonTitleMain' | 'lessonTitleSub' | 'generationId' | 'readOnly'>;
  baseName: string;
  recordId?: number;
  view: Pick<ReturnType<typeof useCardReadingView>, 'maskMode' | 'cycleMask' | 'showReadings' | 'toggleReadings'>;
  tabsId: string;
  tab: CardTab;
  setTab: (tab: CardTab) => void;
  canHighlight: boolean;
  isSavingAnnotation: boolean;
  onHighlight: () => void;
  onDelete: () => void;
  onClose: () => void;
  showToast: (message: string) => void;
};

const maskLabels = {
  off: '自测遮罩：关闭，点击切换为遮住中文',
  zh: '自测遮罩：遮住中文，点击切换为遮住日语',
  ja: '自测遮罩：遮住日语，点击恢复全部显示',
};

function RecallToggle({ view, course = false }: { view: Props['view']; course?: boolean }) {
  const { maskMode, cycleMask } = view;
  const state = maskMode === 'zh' ? '遮中' : '遮日';
  return (
    <button
      className={course ? undefined : 'reading-toggle-button card-recall-toggle'}
      type="button"
      aria-pressed={maskMode !== 'off'}
      aria-label={maskLabels[maskMode]}
      title="自测模式：全显 → 遮中文 → 遮日语 (快捷键 H)"
      data-testid={course ? undefined : 'card-recall-toggle'}
      onMouseDown={course ? undefined : event => event.preventDefault()}
      onClick={cycleMask}
    >
      <EyeOff aria-hidden="true" />
      {course
        ? <>自测<span className="lesson-tool-state" aria-hidden="true">{maskMode === 'off' ? '关' : state}</span></>
        : <> {maskMode === 'off' ? '自测' : state}</>}
    </button>
  );
}

export function CardModalHeader({
  refs, source, baseName, recordId, view, tabsId, tab, setTab, canHighlight, isSavingAnnotation,
  onHighlight, onDelete, onClose, showToast,
}: Props) {
  const { closeRef, titleRef, markRef, moreRef } = refs;
  const { lesson, libraryCard, displayTitle, lessonTitleMain, lessonTitleSub, generationId, readOnly } = source;
  const { showReadings, toggleReadings, maskMode } = view;
  return (
    <header className="react-card-head">
      <div className="card-head-title">
        <h1 id="react-card-title" ref={titleRef} tabIndex={lesson ? -1 : undefined}
          title={lesson && maskMode !== 'off' ? undefined : displayTitle}>
          {lesson && lessonTitleSub ? (
            <>
              <span className="lesson-title-main lesson-card-ja">{lessonTitleMain}</span>
              <span className="lesson-title-sep">：</span>
              <span className="lesson-title-sub lesson-card-zh">{lessonTitleSub}</span>
            </>
          ) : displayTitle}
        </h1>
        {lesson
          ? <>
            <span className="card-type-chip type-lesson">{lesson.lessonLabel || '课程卡'}</span>
            {lesson.speaker && <span className="lesson-speaker" data-speaker={lesson.speaker}>{lesson.speaker === 'teacher' ? '老师说' : '你说'}</span>}
          </>
          : <>
            <span className={`card-type-chip type-${libraryCard?.cardType}`}>{libraryCard ? CARD_TYPE_LABEL[libraryCard.cardType] : '学习卡'}</span>
            {readOnly && <span className="card-modal-readonly">READ ONLY</span>}
          </>}
        {recordId && (
          <Suspense fallback={null}>
            <DeferredManualTagBar
              targetKind="generation"
              targetId={recordId}
              readOnly={readOnly}
              inline
            />
          </Suspense>
        )}
      </div>
      {!lesson && <nav className="card-modal-tabs" aria-label="学习卡片视图" role="tablist" onKeyDown={(event) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const next = event.key === 'Home' ? 'content' : event.key === 'End' ? 'intel' : tab === 'content' ? 'intel' : 'content';
        setTab(next);
        event.currentTarget.querySelector<HTMLButtonElement>(`[data-card-tab="${next}"]`)?.focus();
      }}>
        <button id={`${tabsId}-content`} data-card-tab="content" type="button" role="tab" aria-controls={`${tabsId}-content-panel`} tabIndex={tab === 'content' ? 0 : -1} aria-selected={tab === 'content'} className={tab === 'content' ? 'active' : ''} onClick={() => setTab('content')}>学习内容</button>
        <button id={`${tabsId}-intel`} data-card-tab="intel" type="button" role="tab" aria-controls={`${tabsId}-intel-panel`} tabIndex={tab === 'intel' ? 0 : -1} aria-selected={tab === 'intel'} className={tab === 'intel' ? 'active' : ''} onClick={() => setTab('intel')}>生成信息</button>
      </nav>}
      {lesson && (
        <div className="lesson-card-tools" role="group" aria-label="学习卡操作">
          {lesson.mark && lesson.slug && (
            <Suspense fallback={null}>
              <DeferredLessonMarkButton buttonRef={markRef} slug={lesson.slug} id={baseName} mark={lesson.mark} onToast={showToast} />
            </Suspense>
          )}
          <button type="button" role="switch" aria-checked={showReadings} onClick={toggleReadings}>
            <Languages aria-hidden="true" />显示注音<span className="lesson-tool-state" aria-hidden="true">{showReadings ? '开' : '关'}</span>
          </button>
          <RecallToggle view={view} course />
        </div>
      )}
      <div className="card-head-actions">
        {!readOnly && libraryCard?.cardType === 'trilingual' && generationId && (
          <PracticeEntry generationId={generationId} />
        )}
        {tab === 'content' && !lesson && (
          <>
            <button
              className="reading-toggle-button"
              type="button"
              aria-label={showReadings ? '隐藏注音' : '显示注音'}
              title={showReadings ? '隐藏注音 (快捷键 R)' : '显示注音 (快捷键 R)'}
              aria-pressed={showReadings}
              data-testid="card-reading-toggle"
              onMouseDown={(event) => event.preventDefault()}
              onClick={toggleReadings}
            >
              <Languages aria-hidden="true" /> {showReadings ? '隐藏注音' : '显示注音'}
            </button>
            <RecallToggle view={view} />
          </>
        )}
        {tab === 'content' && !readOnly && (
          <button
            className="highlight-selection-button"
            type="button"
            aria-label="标记为高亮"
            disabled={!canHighlight || isSavingAnnotation}
            onMouseDown={(event) => event.preventDefault()}
            onClick={onHighlight}
          >
            <Highlighter aria-hidden="true" /> {isSavingAnnotation ? '保存中…' : '标记'}
          </button>
        )}
        {!readOnly && <CardMoreMenu triggerRef={moreRef} onDelete={onDelete} />}
        <button ref={closeRef} className="icon-button" type="button" aria-label="关闭学习卡片" data-testid="react-card-modal-close" onClick={onClose}>
          <X aria-hidden="true" />
        </button>
      </div>
    </header>
  );
}
