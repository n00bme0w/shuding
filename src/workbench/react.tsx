import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { WorkbenchService } from './service';
const WorkbenchContext = createContext<WorkbenchService | null>(null);
export function WorkbenchProvider({ children }: { children: ReactNode }) {
  const [service] = useState(() => new WorkbenchService()), generation = useRef(0);
  useEffect(() => {
    const current = ++generation.current;
    // StrictMode replays effects synchronously. Dispose after the replay has had
    // an opportunity to reclaim the same window-scoped service.
    return () => { queueMicrotask(() => { if (generation.current === current) service.dispose(); }); };
  }, [service]);
  return <WorkbenchContext.Provider value={service}>{children}</WorkbenchContext.Provider>;
}
export function useWorkbench() { const value = useContext(WorkbenchContext); if (!value) throw new Error('WorkbenchProvider is missing'); return value; }
export function useWorkbenchState() { const service = useWorkbench(); return useSyncExternalStore(service.state.subscribe, service.state.getSnapshot); }
