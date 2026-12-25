import { LazyMotion, m, MotionConfig } from 'motion/react';
import { useId, useState, type ComponentProps, type KeyboardEvent, type ReactNode } from 'react';
import { cn } from './cn.ts';
import { transitions } from './motion.ts';
import { loadMotionFeatures } from './motionFeatures.ts';
import { panelId, tabId, TabsContext, useTabs } from './tabsContext.ts';

export interface TabsProps extends Omit<ComponentProps<'div'>, 'defaultValue' | 'onChange'> {
  value?: string;
  /** Initially selected tab when uncontrolled. */
  defaultValue?: string;
  onValueChange?: (value: string) => void;
}

export function Tabs({ value, defaultValue = '', onValueChange, children, ...props }: TabsProps) {
  const [uncontrolled, setUncontrolled] = useState(defaultValue);
  const baseId = useId();
  const setValue = (next: string) => {
    setUncontrolled(next);
    onValueChange?.(next);
  };
  return (
    <TabsContext value={{ value: value ?? uncontrolled, setValue, baseId }}>
      <div {...props}>{children}</div>
    </TabsContext>
  );
}

/** Arrow keys, Home and End move between tabs and select them. */
function onTabKeyDown(event: KeyboardEvent<HTMLDivElement>) {
  const tabs = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]:not(:disabled)'),
  );
  const index = tabs.indexOf(document.activeElement as HTMLButtonElement);
  if (index < 0) return;
  const next =
    event.key === 'ArrowRight'
      ? index + 1
      : event.key === 'ArrowLeft'
        ? index - 1
        : event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? tabs.length - 1
            : null;
  if (next === null) return;
  event.preventDefault();
  const tab = tabs[(next + tabs.length) % tabs.length];
  tab?.focus();
  tab?.click();
}

export function TabList({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <LazyMotion features={loadMotionFeatures}>
      <MotionConfig reducedMotion="user">
        <div
          role="tablist"
          aria-label={label}
          onKeyDown={onTabKeyDown}
          // scrolls sideways rather than wrapping when the tabs outgrow a phone
          className={cn(
            'flex gap-1 overflow-x-auto border-b border-border [scrollbar-width:none]',
            className,
          )}
        >
          {children}
        </div>
      </MotionConfig>
    </LazyMotion>
  );
}

export interface TabProps extends Omit<ComponentProps<'button'>, 'value' | 'type' | 'role'> {
  value: string;
  icon?: ReactNode;
}

export function Tab({ value, icon, className, children, onClick, ...props }: TabProps) {
  const tabs = useTabs();
  const selected = tabs.value === value;
  return (
    <button
      {...props}
      type="button"
      role="tab"
      id={tabId(tabs.baseId, value)}
      aria-selected={selected}
      aria-controls={panelId(tabs.baseId, value)}
      tabIndex={selected ? 0 : -1}
      onClick={(event) => {
        onClick?.(event);
        tabs.setValue(value);
      }}
      className={cn(
        'relative flex min-h-11 shrink-0 items-center gap-2 px-3 text-sm font-semibold transition-colors -outline-offset-2 disabled:opacity-50 [&_svg]:size-4',
        selected ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
        className,
      )}
    >
      {icon}
      {children}
      {selected ? (
        <m.span
          aria-hidden="true"
          layoutId={`${tabs.baseId}-indicator`}
          transition={transitions.base}
          className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-primary"
        />
      ) : null}
    </button>
  );
}

export interface TabPanelProps extends Omit<ComponentProps<'div'>, 'role'> {
  value: string;
  /** Keep the content mounted while another tab is selected. */
  keepMounted?: boolean;
}

export function TabPanel({ value, keepMounted = false, className, children, ...props }: TabPanelProps) {
  const tabs = useTabs();
  const selected = tabs.value === value;
  return (
    <div
      {...props}
      role="tabpanel"
      id={panelId(tabs.baseId, value)}
      aria-labelledby={tabId(tabs.baseId, value)}
      tabIndex={0}
      hidden={!selected}
      className={cn('min-w-0 pt-4', className)}
    >
      {selected || keepMounted ? children : null}
    </div>
  );
}
