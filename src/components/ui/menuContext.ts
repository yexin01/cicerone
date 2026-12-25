import { createContext, useContext } from 'react';

export interface MenuContextValue {
  /** Closes the menu and returns focus to its trigger. */
  close: () => void;
}

export const MenuContext = createContext<MenuContextValue | null>(null);

export function useMenu(): MenuContextValue {
  const context = useContext(MenuContext);
  if (!context) throw new Error('Menu items must be rendered inside <Menu>');
  return context;
}

export interface MenuRadioContextValue {
  value: string;
  onValueChange: (value: string) => void;
}

export const MenuRadioContext = createContext<MenuRadioContextValue | null>(null);
