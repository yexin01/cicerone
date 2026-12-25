import { useCallback, useMemo, useState, type MouseEvent, type ReactNode } from 'react';
import { Link, useLocation } from 'wouter';
import { cn } from '../../components/ui/cn.ts';
import { useIsMobile } from '../../components/ui/hooks/useIsMobile.ts';
import { Logo } from './Logo.tsx';
import { primaryNavigation } from './navigation.ts';
import { ShellContext } from './shellContext.ts';
import { ThemeMenu } from './ThemeMenu.tsx';

export interface AppShellProps {
  children: ReactNode;
  /** Header: e.g. the mode badge. */
  status?: ReactNode;
  /** Header: account controls. */
  account?: ReactNode;
  /** Full-width strip under the header, e.g. the offline notice. */
  banner?: ReactNode;
}

function skipToContent(event: MouseEvent<HTMLAnchorElement>) {
  // focus without adding "#main" to the URL (the link-only share keeps its payload in the hash)
  event.preventDefault();
  document.getElementById('main')?.focus();
}

export function AppShell({ children, status, account, banner }: AppShellProps) {
  const [path] = useLocation();
  const isMobile = useIsMobile();
  const [workspaces, setWorkspaces] = useState(0);
  const enterWorkspace = useCallback(() => {
    setWorkspaces((count) => count + 1);
    return () => setWorkspaces((count) => count - 1);
  }, []);
  const shell = useMemo(() => ({ enterWorkspace }), [enterWorkspace]);
  const workspace = workspaces > 0;
  const chromeless = workspace && isMobile;

  return (
    <ShellContext value={shell}>
      <div
        data-print-flow=""
        className={cn('flex flex-col', workspace ? 'h-dvh overflow-hidden' : 'min-h-dvh')}
      >
        <a
          href="#main"
          onClick={skipToContent}
          className="sr-only rounded-md bg-primary font-semibold text-primary-foreground focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-(--z-toast) focus:px-4 focus:py-2.5"
        >
          Skip to content
        </a>
        {chromeless ? null : (
          <header
            data-print="hide"
            className="sticky top-0 z-(--z-header) flex h-(--header-height) shrink-0 items-center gap-2 border-b border-border bg-background/90 pr-[max(0.75rem,env(safe-area-inset-right))] pl-[max(1rem,env(safe-area-inset-left))] backdrop-blur-md sm:gap-4 sm:pl-6"
          >
            <Link href="/" className="flex min-h-11 items-center rounded-md no-underline">
              <Logo />
              <span className="sr-only"> home</span>
            </Link>
            {isMobile ? null : (
              <nav aria-label="Primary" className="ml-2 flex h-full items-stretch gap-1">
                {primaryNavigation.map((item) => {
                  const current = item.matches(path);
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      aria-current={current ? 'page' : undefined}
                      className={cn(
                        'relative flex items-center rounded-md px-3 text-sm font-semibold no-underline transition-colors -outline-offset-4',
                        current
                          ? 'text-foreground after:absolute after:inset-x-3 after:-bottom-px after:h-0.5 after:rounded-full after:bg-primary'
                          : 'text-muted-foreground hover:text-foreground',
                      )}
                    >
                      {item.label}
                    </Link>
                  );
                })}
              </nav>
            )}
            <div className="ml-auto flex min-w-0 items-center gap-1 sm:gap-2">
              {status}
              {account}
              <ThemeMenu />
            </div>
          </header>
        )}
        {banner}
        <main
          id="main"
          tabIndex={-1}
          data-print-flow=""
          className={cn('flex min-w-0 flex-1 flex-col outline-hidden', workspace && 'min-h-0')}
        >
          {children}
        </main>
        {workspace ? null : (
          <footer data-print="hide" className="flex shrink-0 justify-center px-4 py-2">
            <Link
              href="/profile#data-sources"
              className="inline-flex min-h-9 items-center rounded-md px-2 text-caption text-muted-foreground underline-offset-4 hover:text-foreground hover:underline pointer-coarse:min-h-11"
            >
              Data sources
            </Link>
          </footer>
        )}
        {isMobile && !workspace ? (
          <nav
            aria-label="Primary"
            data-tabbar=""
            data-print="hide"
            className="sticky bottom-0 z-(--z-header) flex shrink-0 border-t border-border bg-surface/95 pb-safe backdrop-blur-md"
          >
            {primaryNavigation.map((item) => {
              const current = item.matches(path);
              const Icon = item.icon;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={current ? 'page' : undefined}
                  className={cn(
                    'flex h-(--tabbar-height) flex-1 flex-col items-center justify-center gap-1 text-xs font-semibold no-underline -outline-offset-2',
                    current ? 'text-primary' : 'text-muted-foreground',
                  )}
                >
                  <span
                    className={cn(
                      'flex h-7 w-14 items-center justify-center rounded-full',
                      current && 'bg-primary-subtle',
                    )}
                  >
                    <Icon aria-hidden="true" className="size-5" />
                  </span>
                  {item.label}
                </Link>
              );
            })}
          </nav>
        ) : null}
      </div>
    </ShellContext>
  );
}
