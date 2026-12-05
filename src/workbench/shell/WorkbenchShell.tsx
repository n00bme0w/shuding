import { useEffect, type ReactNode } from 'react';
import { useWorkbench } from '../react';
import { CommandPalette } from '../command-palette/CommandPalette';
import { installWorkbenchKeybindings } from '../keybindings';
import { ExtensionProvider } from '../../extensions/renderer/ExtensionHost';
import '../workbench.css';
export function WorkbenchShell({ children }: { children: ReactNode }) {
  const workbench = useWorkbench();
  useEffect(() => installWorkbenchKeybindings(workbench), [workbench]);
  return <ExtensionProvider>{children}<CommandPalette /></ExtensionProvider>;
}
