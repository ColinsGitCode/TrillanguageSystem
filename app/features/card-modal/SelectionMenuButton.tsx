import { useRef, useState, type ComponentPropsWithRef } from 'react';
import type { MenuSpec, SelectionMenuSurface } from './SelectionMenuSurface';

type Props = MenuSpec & ComponentPropsWithRef<'button'> & {
  showToast: (message: string) => void;
};

// Keep the toolbar usable without the popup library. The loaded surface owns
// subsequent opens for this trigger until its selection occurrence changes.
export function SelectionMenuButton({ kind, items, showToast, ...trigger }: Props) {
  const [loaded, setLoaded] = useState<{ Surface: typeof SelectionMenuSurface; keyboard: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef<symbol | null>(null);

  function cancel() {
    pending.current = null;
    setBusy(false);
  }

  async function open(button: HTMLButtonElement, keyboard: boolean) {
    if (pending.current) return cancel();
    button.focus({ preventScroll: true });
    const request = Symbol('open-menu');
    pending.current = request;
    setBusy(true);
    try {
      const { SelectionMenuSurface } = await import('./SelectionMenuSurface');
      if (pending.current !== request || !button.isConnected || button.disabled) return;
      setLoaded({ Surface: SelectionMenuSurface, keyboard });
    } catch {
      if (pending.current === request && button.isConnected) showToast('菜单加载失败，请刷新页面后重试');
    } finally {
      if (pending.current === request) cancel();
    }
  }

  if (loaded) {
    return <loaded.Surface kind={kind} items={items} keyboard={loaded.keyboard} trigger={trigger} />;
  }
  return <button {...trigger} type="button" aria-haspopup="menu" aria-expanded="false" aria-busy={busy}
    onBlur={cancel}
    onClick={event => void open(event.currentTarget, event.detail === 0)}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing) return;
      if (event.key === 'Escape' && pending.current) {
        event.preventDefault();
        event.stopPropagation();
        cancel();
      } else if (['Enter', ' ', 'ArrowDown'].includes(event.key)) {
        event.preventDefault();
        if (!event.repeat) void open(event.currentTarget, true);
      }
    }}
  />;
}
