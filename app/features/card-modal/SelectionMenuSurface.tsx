import { useRef, type ComponentPropsWithRef, type ReactNode } from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { useOverlayScope } from '../../components/overlays/OverlayScope';

type Item = { label: string; icon?: ReactNode; run: () => void };

export type MenuSpec = {
  kind: 'color' | 'generate' | 'more';
  items: Item[];
};

type Props = MenuSpec & {
  keyboard: boolean;
  trigger: ComponentPropsWithRef<'button'>;
};

export function SelectionMenuSurface({ kind, items, keyboard, trigger }: Props) {
  const { container } = useOverlayScope();
  const firstKeyboardOpen = useRef(keyboard);
  const afterClose = useRef<(() => void) | null>(null);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const align = kind === 'color' ? 'start' : kind === 'generate' ? 'end' : 'center';

  return <DropdownMenu.Root defaultOpen modal={false}>
    <DropdownMenu.Trigger asChild ref={menuTrigger} disabled={trigger.disabled}>
      <button {...trigger} type="button" />
    </DropdownMenu.Trigger>
    <DropdownMenu.Portal container={container}>
      <DropdownMenu.Content
        className={kind === 'color' ? 'csa-gen-menu csa-color-menu' : 'csa-gen-menu'}
        sideOffset={5}
        align={align}
        onFocus={event => {
          // Radix was not mounted when the first keyboard event happened.
          if (!firstKeyboardOpen.current || event.target !== event.currentTarget) return;
          firstKeyboardOpen.current = false;
          event.currentTarget.querySelector<HTMLElement>('[role="menuitem"]:not([data-disabled])')?.focus({ preventScroll: true });
        }}
        onCloseAutoFocus={event => {
          const action = afterClose.current;
          afterClose.current = null;
          if (!action) return;
          event.preventDefault();
          const owner = menuTrigger.current;
          window.requestAnimationFrame(() => { if (owner?.isConnected) action(); });
        }}
      >
        {items.map(({ label, icon, run }) => (
          <DropdownMenu.Item key={label} asChild disabled={trigger.disabled} onSelect={() => {
            // The next panel owns focus only after the menu releases it.
            if (kind === 'more') afterClose.current = run;
            else run();
          }}>
            <button type="button" disabled={trigger.disabled}>{icon}{label}</button>
          </DropdownMenu.Item>
        ))}
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  </DropdownMenu.Root>;
}
