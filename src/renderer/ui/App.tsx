import { WorkbenchProvider } from '../../workbench/react';
import { WorkbenchShell } from '../../workbench/shell/WorkbenchShell';
import { ReaderWorkspace } from '../../features/reader/ReaderWorkspace';

export function App() {
  return <WorkbenchProvider><WorkbenchShell><ReaderWorkspace /></WorkbenchShell></WorkbenchProvider>;
}
