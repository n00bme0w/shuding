import type { WorkbenchService } from './service';

export function installWorkbenchKeybindings(workbench: WorkbenchService) {
  const toggle = () => {
    const state = workbench.state.getSnapshot();
    if (state.quickInput) workbench.finishInput(undefined); else if (state.paletteOpen) workbench.closePalette(); else workbench.openPalette();
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.isComposing || event.repeat) return;
    const requested = (event.code === 'KeyI' && (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey) || event.key === 'F1';
    if (!requested) return;
    event.preventDefault(); event.stopImmediatePropagation();
    toggle();
  };
  window.addEventListener('keydown', onKey, true);
  const unsubscribe = window.shuding?.subscribeWorkbenchActions?.(action => { if (action === 'commands.open') toggle(); });
  return () => { window.removeEventListener('keydown', onKey, true); unsubscribe?.(); };
}
