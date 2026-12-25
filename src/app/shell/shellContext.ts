import { createContext, useContext, useLayoutEffect } from 'react';

export interface ShellContextValue {
  /** Registers a full-height screen; returns the release function. */
  enterWorkspace: () => () => void;
}

export const ShellContext = createContext<ShellContextValue | null>(null);

/**
 * For app-like screens that fill the viewport and scroll inside themselves. While mounted the shell
 * takes exactly the viewport height, and on phones drops its header and tab bar so the screen can
 * provide its own.
 */
export function useWorkspaceShell(): void {
  const shell = useContext(ShellContext);
  useLayoutEffect(() => shell?.enterWorkspace(), [shell]);
}
