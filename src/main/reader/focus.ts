import type { ReaderFocusState } from '../../shared';

type FocusWindow = {
  isFullScreen(): boolean;
  setFullScreen(enabled: boolean): void;
  isDestroyed(): boolean;
  on(event: string, listener: () => void): unknown;
  removeListener(event: string, listener: () => void): unknown;
};

// Window state belongs to the main process. Native fullscreen changes and
// rapid reversals must pass through the same controller as the toolbar.
export function createReaderFocusController(window: FocusWindow, notify: (state: ReaderFocusState) => void, transitionTimeout = 5_000) {
  let enabled = false;
  let previousFullscreen = false;
  let changing = false;
  let tail = Promise.resolve<ReaderFocusState>({ enabled: false, fullscreen: window.isFullScreen() });
  const state = (): ReaderFocusState => ({ enabled, fullscreen: !window.isDestroyed() && window.isFullScreen() });
  const onNativeExit = () => {
    if (enabled && !changing) {
      enabled = false;
      notify(state());
    }
  };
  window.on('leave-full-screen', onNativeExit);

  const fullscreen = (target: boolean) => new Promise<void>((resolve, reject) => {
    if (window.isDestroyed()) { reject(new Error('窗口已关闭')); return; }
    if (window.isFullScreen() === target) { resolve(); return; }
    const event = target ? 'enter-full-screen' : 'leave-full-screen';
    const finish = (error?: Error) => {
      clearTimeout(timer);
      window.removeListener(event, complete);
      window.removeListener('closed', closed);
      error ? reject(error) : resolve();
    };
    const complete = () => finish();
    const closed = () => finish(new Error('窗口已关闭'));
    const timer = setTimeout(() => finish(window.isFullScreen() === target ? undefined : new Error('全屏切换未完成，请重试')), transitionTimeout);
    window.on(event, complete);
    window.on('closed', closed);
    try { window.setFullScreen(target); }
    catch (error) { finish(error instanceof Error ? error : new Error(String(error))); }
  });

  return {
    getState: state,
    setEnabled(next: boolean): Promise<ReaderFocusState> {
      const operation = tail.catch(() => state()).then(async () => {
        if (next === enabled) return state();
        changing = true;
        const prior = enabled;
        if (next) previousFullscreen = window.isFullScreen();
        try {
          await fullscreen(next || previousFullscreen);
          enabled = next;
          const result = state();
          notify(result);
          return result;
        } catch (error) {
          enabled = prior && !window.isDestroyed() && window.isFullScreen();
          notify(state());
          throw error;
        } finally { changing = false; }
      });
      tail = operation;
      return operation;
    },
    dispose() { window.removeListener('leave-full-screen', onNativeExit); }
  };
}
