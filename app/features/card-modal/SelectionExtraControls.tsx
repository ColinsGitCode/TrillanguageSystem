import { BookOpen, MoreHorizontal, Search } from 'lucide-react';
import type { Ref } from 'react';
import type { SelectionScope } from './selection';
import { SelectionMenuButton } from './SelectionMenuButton';

export function SelectionMoreActions({
  hasPronunciation, readOnly, onPronunciation, onKnowledge, onNote, triggerRef, showToast,
}: {
  hasPronunciation: boolean;
  readOnly: boolean;
  onPronunciation: () => void;
  onKnowledge: () => void;
  onNote: () => void;
  triggerRef: Ref<HTMLButtonElement>;
  showToast: (message: string) => void;
}) {
  return <SelectionMenuButton
    kind="more"
    className="csa-icon-action"
    ref={triggerRef}
    aria-label="更多学习操作"
    title="更多学习操作"
    showToast={showToast}
    items={[
      ...(hasPronunciation ? [{ label: '查看日语读音详情', icon: <BookOpen aria-hidden="true" />, run: onPronunciation }] : []),
      { label: '查知识点', icon: <Search aria-hidden="true" />, run: onKnowledge },
      ...(!readOnly ? [{ label: '记笔记', run: onNote }] : []),
    ]}
  >
    <MoreHorizontal aria-hidden="true" />
  </SelectionMenuButton>;
}

export function SelectionScopeControls({ value, onChange }: {
  value: SelectionScope; onChange: (value: SelectionScope) => void;
}) {
  return <div className="csa-scope" role="group" aria-label="调整选区范围">
    {(['original', 'word', 'phrase', 'sentence'] as const).map((scope, index) => <button key={scope} type="button"
      aria-pressed={value === scope} onClick={() => onChange(scope)}>{['原选', '词', '短语', '整句'][index]}</button>)}
  </div>;
}
