import type {
  WorkflowOperation,
  WorkflowStage,
  WorkflowStageItem,
  WorkflowTask,
  WorkflowTaskState,
} from './workflow-types';

export const WORKFLOW_STAGES: ReadonlyArray<{ id: WorkflowStage; label: string }> = [
  { id: 'intake', label: '接收草稿' },
  { id: 'review', label: '人工确认' },
  { id: 'release', label: '发布检查' },
  { id: 'processing', label: '后台处理' },
  { id: 'complete', label: '完成' },
];

export function filterWorkflowTasks(
  tasks: WorkflowTask[],
  filter: 'all' | WorkflowTaskState,
  query = ''
) {
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const filtered = tasks.filter((task) => (
    (filter === 'all' || task.state === filter)
    && (!normalizedQuery || [
      task.title,
      task.summary,
      ...(task.reasons || []),
    ].some((value) => String(value || '').toLocaleLowerCase().includes(normalizedQuery)))
  ));
  return [...filtered].sort((left, right) => {
    const priority = { needs_attention: 0, pending: 1, confirmed: 2 };
    return priority[left.state] - priority[right.state] || left.ordinal - right.ordinal;
  });
}

