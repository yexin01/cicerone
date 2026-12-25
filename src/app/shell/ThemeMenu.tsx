import { Monitor, Moon, Sun } from 'lucide-react';
import { IconButton } from '../../components/ui/IconButton.tsx';
import { Menu } from '../../components/ui/Menu.tsx';
import { MenuRadioGroup, MenuRadioItem } from '../../components/ui/MenuItem.tsx';
import { useTheme, type ThemePreference } from '../../components/ui/theme.ts';

export function ThemeMenu() {
  const { preference, resolved, setPreference } = useTheme();
  return (
    <Menu
      label="Theme"
      align="end"
      trigger={
        <IconButton label="Change theme" tooltipSide="bottom">
          {resolved === 'dark' ? <Moon aria-hidden="true" /> : <Sun aria-hidden="true" />}
        </IconButton>
      }
    >
      <MenuRadioGroup
        label="Theme"
        value={preference}
        onValueChange={(value) => setPreference(value as ThemePreference)}
      >
        <MenuRadioItem value="light" icon={<Sun aria-hidden="true" />}>
          Light
        </MenuRadioItem>
        <MenuRadioItem value="dark" icon={<Moon aria-hidden="true" />}>
          Dark
        </MenuRadioItem>
        <MenuRadioItem value="system" icon={<Monitor aria-hidden="true" />}>
          Same as device
        </MenuRadioItem>
      </MenuRadioGroup>
    </Menu>
  );
}
