import { lazy, Suspense } from 'react';
import {
  ArrowRight,
  BookOpenCheck,
  CheckCircle2,
  Clock3,
  Link2,
  Plus,
  Search,
} from 'lucide-react';
import type { ManualQueueIntent, StudyItem } from '../learning/types';
import {
  evidenceSourceLabels,
  formKindLabels,
  itemStatus,
  kindLabels,
  languageLabels,
  studyUnitLabels,
} from './knowledge-labels';
import type { KnowledgePoint } from './types';

const DeferredManualTagBar = lazy(async () => {
  const module = await import('../manual-tags/ManualTagBar');
  return { default: module.ManualTagBar };
});

export interface KnowledgePointPanelProps {
  point: KnowledgePoint | null;
  hasQuery: boolean;
  recentLookupCount: number;
  resolutionCaseCount: number;
  onFocusSearch: () => void;
  onOpenResolution: () => void;
}

export function KnowledgePointPanel({
  point,
  hasQuery,
  recentLookupCount,
  resolutionCaseCount,
  onFocusSearch,
  onOpenResolution,
}: KnowledgePointPanelProps) {
  return (
    <main className="surface knowledge-point-panel">
      {!point && !hasQuery && (
        <div className="knowledge-start-state" data-testid="knowledge-start-state">
          <Search aria-hidden="true" />
          <p className="eyebrow">开始一次明确查找</p>
          <h2>{recentLookupCount ? '继续查找一个知识点' : '查找第一个知识点'}</h2>
          <p>输入一个英文或日文词语、短语或语法。系统会显示规范形、相关词形和出现证据，但不会直接改变复习时间。</p>
          <div>
            <button type="button" className="primary" onClick={onFocusSearch}>开始查找</button>
            {resolutionCaseCount > 0 && (
              <button type="button" onClick={onOpenResolution}>
                处理 {resolutionCaseCount} 个待确认项
              </button>
            )}
          </div>
        </div>
      )}
      {!point && hasQuery && (
        <div className="knowledge-placeholder">
          <BookOpenCheck aria-hidden="true" />
          <h2>选择或提交一个知识点</h2>
          <p>这里会显示规范形、相关词形和来源证据。</p>
        </div>
      )}
      {point && (
        <>
          <header className="knowledge-point-head">
            <div>
              <p className="eyebrow">{languageLabels[point.language]} · {kindLabels[point.kind]}</p>
              <h2>{point.canonicalForm}</h2>
              {point.canonicalReading && <p>{point.canonicalReading}</p>}
            </div>
            <div className="knowledge-stat-row">
              <span><b>{point.stats?.reviewEventCount || 0}</b>复习</span>
              <span><b>{point.stats?.explicitLookupCount30d || 0}</b>近 30 天查找</span>
              <span><b>{point.stats?.studyItemCount || 0}</b>学习单元</span>
            </div>
          </header>
          <Suspense fallback={null}><DeferredManualTagBar targetKind="knowledge_point" targetId={point.id} compact /></Suspense>
          <section className="knowledge-forms">
            <h3>相关词形</h3>
            <div>
              {point.forms.map((form) => (
                <span key={`${form.id}-${form.linkKind}`}>
                  <b>{form.text}</b>
                  <small>{formKindLabels[form.linkKind]}</small>
                </span>
              ))}
            </div>
          </section>
          <section className="knowledge-evidence">
            <h3>出现位置</h3>
            {point.evidence.length ? point.evidence.map((evidence) => (
              <article key={evidence.id}>
                <span>{evidenceSourceLabels[evidence.sourceKind]}</span>
                <p>{evidence.sourceText}</p>
                <small>{evidence.evidenceRole === 'primary' ? '主要内容' : '上下文内容'}</small>
              </article>
            )) : <p>暂无内容来源。</p>}
          </section>
        </>
      )}
    </main>
  );
}

export interface KnowledgeLearningPanelProps {
  point: KnowledgePoint | null;
  remainingCapacity: number;
  actionMessage: string;
  studyItemCount: number;
  studyItems: StudyItem[];
  planActive: boolean;
  queuedItemIds: Set<number>;
  intentByItem: Map<number, ManualQueueIntent>;
  hasTodayLearning: boolean;
  onRequestAdd: (item: StudyItem) => void;
}

export function KnowledgeLearningPanel({
  point,
  remainingCapacity,
  actionMessage,
  studyItemCount,
  studyItems,
  planActive,
  queuedItemIds,
  intentByItem,
  hasTodayLearning,
  onRequestAdd,
}: KnowledgeLearningPanelProps) {
  return (
    <aside className="surface knowledge-learning-panel">
      <header>
        <p className="eyebrow">学习操作</p>
        <h2>加入本次学习</h2>
        <span>{remainingCapacity} 可用</span>
      </header>
      {actionMessage && <div className="knowledge-action-message"><CheckCircle2 aria-hidden="true" />{actionMessage}</div>}
      {!point && (
        <div className="knowledge-placeholder">
          <Link2 aria-hidden="true" />
          <h2>学习连接</h2>
          <p>选中已归属的知识点后，这里显示可加入本次学习的来源单元。待确认内容不会进入学习队列。</p>
        </div>
      )}
      {point && studyItemCount === 0 && (
        <div className="knowledge-placeholder">
          <Link2 aria-hidden="true" />
          <p>这个知识点暂未关联可复习内容。</p>
        </div>
      )}
      <div className="knowledge-item-list">
        {studyItems.map((item) => {
          const intent = intentByItem.get(item.id);
          const queued = queuedItemIds.has(item.id);
          const status = itemStatus(item, queued, intent?.status);
          const canAdd = Boolean(planActive && item.scheduleState && !queued && !intent);
          return (
            <article key={item.id}>
              <div>
                <span>{studyUnitLabels[item.unitKind] || '学习内容'}</span>
                <strong>{item.source.title}</strong>
                <small>{item.scheduleState ? `下次到期 ${new Date(item.scheduleState.dueAtUtc).toLocaleDateString('zh-CN')}` : '尚未开始复习'}</small>
              </div>
              <button type="button" disabled={!canAdd} onClick={() => onRequestAdd(item)}>
                {canAdd ? <><Plus aria-hidden="true" />加入</> : status}
              </button>
            </article>
          );
        })}
      </div>
      {hasTodayLearning ? (
        <a className="knowledge-open-learning" href="/learn">
          <Clock3 aria-hidden="true" />查看今日学习<ArrowRight aria-hidden="true" />
        </a>
      ) : null}
    </aside>
  );
}
