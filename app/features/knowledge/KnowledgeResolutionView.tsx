import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle } from 'lucide-react';
import { DialogSurface } from '../../components/overlays';
import { PageState } from '../../components/states';
import {
  ContextTools,
  ReviewSummary,
  TaskWorkbench,
  type WorkflowTask,
  type WorkflowTaskState,
} from '../../components/workflow';
import { knowledgeApi } from './knowledge-api';
import {
  apiCode,
  candidateSourceLabel,
  kindLabels,
  languageLabels,
  resolutionCaseLabel,
  resolutionFilters,
} from './knowledge-labels';
import type { ResolutionCase } from './types';

export interface KnowledgeResolutionViewProps {
  resolutionCases: ResolutionCase[];
  casesLoading: boolean;
  casesError: boolean;
  hasCasesData: boolean;
  onRefetchCases: () => void;
  selectedCaseId: number | null;
  onSelectCase: (caseId: number) => void;
  onClose: (replace?: boolean) => void;
  onResolvedPoint: (pointId: number, message: string) => void;
  onDismissed: (message: string) => void;
}

export function KnowledgeResolutionView({
  resolutionCases,
  casesLoading,
  casesError,
  hasCasesData,
  onRefetchCases,
  selectedCaseId,
  onSelectCase,
  onClose,
  onResolvedPoint,
  onDismissed,
}: KnowledgeResolutionViewProps) {
  const queryClient = useQueryClient();
  const [resolutionFilter, setResolutionFilter] = useState<'all' | WorkflowTaskState>('all');
  const [resolutionSearch, setResolutionSearch] = useState('');
  const [resolutionForm, setResolutionForm] = useState({
    canonicalForm: '',
    canonicalReading: '',
    senseDiscriminator: '',
  });
  const [resolutionReview, setResolutionReview] = useState<'resolve' | 'dismiss' | null>(null);
  const [resolutionError, setResolutionError] = useState('');

  const resolutionCaseQuery = useQuery({
    queryKey: ['knowledge', 'resolution-case', selectedCaseId],
    queryFn: () => knowledgeApi.resolutionCase(selectedCaseId!),
    enabled: selectedCaseId !== null,
  });

  const selectedCase = resolutionCaseQuery.data?.resolutionCase
    || resolutionCases.find((item) => item.id === selectedCaseId)
    || null;

  const resolutionTasks = useMemo<WorkflowTask[]>(() => resolutionCases.map((item, index) => ({
    id: String(item.id),
    ordinal: index + 1,
    title: item.normalizedInput,
    summary: `${languageLabels[item.language]} · ${kindLabels[item.kindHint] || item.kindHint}`,
    state: 'pending',
    reasons: [resolutionCaseLabel(item.caseKind)],
    metadata: { revision: item.revision, caseKind: item.caseKind },
  })), [resolutionCases]);

  useEffect(() => {
    if (!selectedCase) return;
    const preferred = selectedCase.candidates[0];
    setResolutionForm({
      canonicalForm: preferred?.canonicalForm || '',
      canonicalReading: preferred?.canonicalReading || selectedCase.normalizedInput,
      senseDiscriminator: '',
    });
    setResolutionError('');
  // eslint-disable-next-line react-hooks/exhaustive-deps -- refills the form only when another case or revision is selected
  }, [selectedCase?.id, selectedCase?.revision]);

  const resolutionMutation = useMutation({
    mutationFn: ({ resolutionCase, action }: { resolutionCase: ResolutionCase; action: 'resolve' | 'dismiss' }) => (
      knowledgeApi.decideResolutionCase(resolutionCase.id, {
        eventKey: `resolution:${crypto.randomUUID()}`,
        action,
        revision: resolutionCase.revision,
        ...(action === 'resolve' ? {
          point: {
            kind: resolutionCase.kindHint,
            language: resolutionCase.language,
            canonicalForm: resolutionForm.canonicalForm.trim(),
            canonicalReading: resolutionForm.canonicalReading.trim(),
            senseDiscriminator: resolutionForm.senseDiscriminator.trim(),
          },
        } : {}),
        publicReason: action === 'resolve'
          ? 'User confirmed the canonical knowledge point in the unresolved workbench.'
          : 'User dismissed the unresolved case in the workbench.',
      })
    ),
    onSuccess: async (data) => {
      setResolutionReview(null);
      setResolutionError('');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['knowledge', 'resolution-cases'] }),
        queryClient.invalidateQueries({ queryKey: ['knowledge', 'recent-lookups'] }),
        queryClient.invalidateQueries({ queryKey: ['knowledge', 'search'] }),
      ]);
      if (data.point) {
        onResolvedPoint(data.point.id, '待确认项已归属到知识点；学习调度状态没有被修改。');
      } else {
        onDismissed('待确认项已忽略；历史 lookup 事实保持不变。');
      }
    },
    onError: async (error) => {
      const code = apiCode(error);
      setResolutionError(code === 'KG_RESOLUTION_STALE'
        ? '该待确认项已在其它页面更新。请刷新候选后重新确认。'
        : error instanceof Error ? error.message : '暂时无法保存裁决。');
      if (code === 'KG_RESOLUTION_STALE') {
        await queryClient.invalidateQueries({ queryKey: ['knowledge', 'resolution-case'] });
        await queryClient.invalidateQueries({ queryKey: ['knowledge', 'resolution-cases'] });
      }
    },
  });

  return (
    <>
      <section className="surface knowledge-resolution-workflow" data-testid="knowledge-resolution-workbench">
        <TaskWorkbench
          storageKey="knowledge-resolution"
          tasks={resolutionTasks}
          activeId={selectedCaseId ? String(selectedCaseId) : null}
          filter={resolutionFilter}
          onFilter={setResolutionFilter}
          onSelect={(id) => onSelectCase(Number(id))}
          query={resolutionSearch}
          onQuery={setResolutionSearch}
          searchPlaceholder="搜索待确认项"
          filterOptions={resolutionFilters}
          stateLabels={{ pending: '待确认' }}
          tools={(
            <ContextTools
              title="判断依据"
              sections={selectedCase ? [
                {
                  label: '候选',
                  value: selectedCase.candidates.length ? (
                    <ul>{selectedCase.candidates.map((candidate, index) => (
                      <li key={`${candidate.canonicalForm || 'candidate'}-${index}`}>
                        <strong>{candidate.canonicalForm || '未命名候选'}</strong>
                        {candidate.canonicalReading && <span>{candidate.canonicalReading}</span>}
                        <small>{candidateSourceLabel(candidate.source, candidate.reason)}</small>
                      </li>
                    ))}</ul>
                  ) : <p>确定性分析没有生成可安全接受的候选。</p>,
                },
                {
                  label: '词形',
                  value: <p><strong>{selectedCase.normalizedInput}</strong><br />{languageLabels[selectedCase.language]} · {kindLabels[selectedCase.kindHint]}</p>,
                },
                {
                  label: '来源',
                  value: <p>{selectedCase.evidenceId ? `来源记录 #${selectedCase.evidenceId}` : '这个待确认项来自一次主动查找，没有对应的卡片来源。'}</p>,
                },
                {
                  label: '记录',
                  value: <p>确认事项 #{selectedCase.id}<br />版本 {selectedCase.revision}<br />{resolutionCaseLabel(selectedCase.caseKind)}</p>,
                },
              ] : []}
            />
          )}
        >
          {!selectedCase ? (
            casesLoading && !hasCasesData ? (
              <PageState
                variant="loading"
                title="正在读取待确认项"
                description="正在恢复需要人工确认的知识点。"
                compact
                testId="knowledge-resolution-loading"
              />
            ) : casesError && !hasCasesData ? (
              <PageState
                variant="error"
                title="待确认项暂时无法读取"
                description="现有裁决记录没有被修改。"
                actions={<button className="primary" type="button" onClick={onRefetchCases}>重新读取</button>}
                compact
                testId="knowledge-resolution-error"
              />
            ) : (
              <div className="knowledge-placeholder">
                <AlertCircle aria-hidden="true" />
                <h2>没有待确认项</h2>
                <p>确定性规则无法安全归属的输入会出现在这里。</p>
                <button type="button" onClick={() => onClose()}>返回知识点查找</button>
              </div>
            )
          ) : (
            <div className="knowledge-resolution-editor">
              <header>
                <div><p className="eyebrow">待确认 · 版本 {selectedCase.revision}</p><h2>{selectedCase.normalizedInput}</h2><p>系统不会自动采用候选结果，只有人工确认后才会建立正式知识点。</p></div>
                <button type="button" onClick={() => onClose()}>返回查找</button>
              </header>
              {resolutionError && <div className="knowledge-resolution-error" role="alert">{resolutionError}</div>}
              {selectedCase.candidates.length > 0 && (
                <section>
                  <h3>候选身份</h3>
                  <div className="knowledge-candidate-grid">
                    {selectedCase.candidates.map((candidate, index) => (
                      <button
                        key={`${candidate.canonicalForm || 'candidate'}-${index}`}
                        type="button"
                        onClick={() => setResolutionForm({
                          canonicalForm: candidate.canonicalForm || '',
                          canonicalReading: candidate.canonicalReading || '',
                          senseDiscriminator: '',
                        })}
                      >
                        <strong>{candidate.canonicalForm || '未命名候选'}</strong>
                        <span>{candidate.canonicalReading || '无读音'}</span>
                        <small>{candidateSourceLabel(candidate.source, candidate.reason)}</small>
                      </button>
                    ))}
                  </div>
                </section>
              )}
              <fieldset>
                <legend>人工确认的知识点身份</legend>
                <label>规范形<input value={resolutionForm.canonicalForm} onChange={(event) => setResolutionForm({ ...resolutionForm, canonicalForm: event.target.value })} placeholder="例如：橋" /></label>
                <label>读音<input value={resolutionForm.canonicalReading} onChange={(event) => setResolutionForm({ ...resolutionForm, canonicalReading: event.target.value })} placeholder="例如：はし" /></label>
                <label>义项标识（可选）<input value={resolutionForm.senseDiscriminator} onChange={(event) => setResolutionForm({ ...resolutionForm, senseDiscriminator: event.target.value })} placeholder="仅在需要区分同形义项时填写" /></label>
              </fieldset>
              <div className="knowledge-resolution-boundary">
                <strong>当前操作范围</strong>
                <p>同一个写法若要拆成多个词义，或把多个知识点合并，需要使用专门的身份调整流程。这里仅确认或忽略当前候选。</p>
              </div>
              <footer>
                <button type="button" onClick={() => setResolutionReview('dismiss')}>忽略此项</button>
                <button type="button" className="primary" disabled={!resolutionForm.canonicalForm.trim()} onClick={() => setResolutionReview('resolve')}>检查并确认归属</button>
              </footer>
            </div>
          )}
        </TaskWorkbench>
      </section>

      {resolutionReview && selectedCase && (
        <DialogSurface
          className="knowledge-resolution-review"
          role="alertdialog"
          size="large"
          ariaLabel="确认知识点裁决"
          closeLabel="返回待确认项"
          busy={resolutionMutation.isPending}
          onClose={() => setResolutionReview(null)}
        >
          <ReviewSummary
            title={resolutionReview === 'resolve' ? '确认知识点归属' : '确认忽略待确认项'}
            description="此操作只保存本次人工决定并更新知识点状态，不会改变复习安排或学习计划。"
            items={[
              { id: 'input', label: '待确认输入', value: selectedCase.normalizedInput },
              { id: 'identity', label: '目标身份', value: resolutionReview === 'resolve' ? resolutionForm.canonicalForm : '不归属' },
              { id: 'language', label: '语言 / 类型', value: `${languageLabels[selectedCase.language]} · ${kindLabels[selectedCase.kindHint]}` },
              { id: 'revision', label: '确认项版本', value: selectedCase.revision },
              { id: 'candidates', label: '候选数量', value: selectedCase.candidates.length },
              { id: 'effect', label: '复习影响', value: '不改变复习安排', tone: 'success' },
            ]}
            warnings={[
              '原始查找记录保持不变，本次人工决定会作为一条新记录保存。',
              ...(selectedCase.candidates.some((candidate) => candidate.source === 'llm-proposal')
                ? ['存在 AI 候选；只有这次人工选择会成为正式结果。']
                : []),
            ]}
            actionLabel={resolutionReview === 'resolve' ? `确认归属为 ${resolutionForm.canonicalForm}` : '确认忽略此项'}
            actionPendingLabel="正在保存人工裁决…"
            actionDisabled={resolutionMutation.isPending || (resolutionReview === 'resolve' && !resolutionForm.canonicalForm.trim())}
            actionPending={resolutionMutation.isPending}
            onAction={() => resolutionMutation.mutate({ resolutionCase: selectedCase, action: resolutionReview })}
          />
        </DialogSurface>
      )}
    </>
  );
}
