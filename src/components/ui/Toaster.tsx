import { CircleAlert, CircleCheck, Info, X } from 'lucide-react';
import { AnimatePresence, LazyMotion, m, MotionConfig, type PanInfo } from 'motion/react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { cn } from './cn.ts';
import { transitions } from './motion.ts';
import { loadMotionFeatures } from './motionFeatures.ts';
import { useTopModal } from './overlay/modalStack.ts';
import { Spinner } from './Spinner.tsx';
import { toast, useToasts, type ToastRecord } from './toast.ts';

const SWIPE_DISTANCE = 80;
const SWIPE_VELOCITY = 500;

/** Calls `onDone` after `duration` ms of unpaused time. */
function useCountdown(duration: number, version: number, paused: boolean, onDone: () => void) {
  const remaining = useRef({ version, ms: duration });
  const done = useRef(onDone);
  useEffect(() => {
    done.current = onDone;
  });
  useEffect(() => {
    if (remaining.current.version !== version) remaining.current = { version, ms: duration };
    if (paused || !Number.isFinite(duration)) return;
    const startedAt = Date.now();
    const timer = window.setTimeout(() => done.current(), remaining.current.ms);
    return () => {
      window.clearTimeout(timer);
      if (remaining.current.version === version) {
        remaining.current.ms = Math.max(1000, remaining.current.ms - (Date.now() - startedAt));
      }
    };
  }, [duration, version, paused]);
}

function ToastIcon({ tone }: { tone: ToastRecord['tone'] }) {
  if (tone === 'loading') return <Spinner size="sm" className="text-primary" />;
  if (tone === 'success') return <CircleCheck aria-hidden="true" className="size-5 text-success" />;
  if (tone === 'error') return <CircleAlert aria-hidden="true" className="size-5 text-danger" />;
  return <Info aria-hidden="true" className="size-5 text-info" />;
}

interface ToastItemProps {
  record: ToastRecord;
  paused: boolean;
  /** Called before a button inside the toast removes it. */
  onLeave: (button: HTMLElement) => void;
}

function ToastItem({ record, paused, onLeave }: ToastItemProps) {
  const close = () => toast.dismiss(record.id);
  useCountdown(record.duration, record.version, paused, close);
  return (
    <m.li
      layout="position"
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.96, transition: transitions.fast }}
      transition={transitions.enter}
      drag="x"
      dragConstraints={{ left: 0, right: 0 }}
      dragElastic={0.7}
      onDragEnd={(_event: unknown, info: PanInfo) => {
        if (Math.abs(info.offset.x) > SWIPE_DISTANCE || Math.abs(info.velocity.x) > SWIPE_VELOCITY) close();
      }}
      data-tone={record.tone}
      className={cn(
        'pointer-events-auto flex w-full touch-pan-y items-start gap-3 rounded-xl border border-border bg-surface-raised py-3 pr-2 pl-4 text-sm text-foreground shadow-lg',
        record.tone === 'error' && 'border-danger/40',
      )}
    >
      <span className="mt-1 flex shrink-0">
        <ToastIcon tone={record.tone} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5 py-1">
        <p className="font-semibold break-words">{record.title}</p>
        {record.description ? (
          <p className="text-caption break-words text-muted-foreground">{record.description}</p>
        ) : null}
      </div>
      {record.action ? (
        <button
          type="button"
          onClick={(event) => {
            onLeave(event.currentTarget);
            record.action?.onClick();
            close();
          }}
          className="min-h-8 shrink-0 self-center rounded-md border border-border-strong px-3 font-semibold text-primary hover:bg-muted pointer-coarse:min-h-11"
        >
          {record.action.label}
        </button>
      ) : null}
      <button
        type="button"
        aria-label="Dismiss notification"
        onClick={(event) => {
          onLeave(event.currentTarget);
          close();
        }}
        className="flex size-8 shrink-0 items-center justify-center self-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground pointer-coarse:size-11"
      >
        <X aria-hidden="true" className="size-4" />
      </button>
    </m.li>
  );
}

function ToastList({
  records,
  live,
  paused,
  onLeave,
}: {
  records: readonly ToastRecord[];
  live: 'polite' | 'assertive';
  paused: boolean;
  onLeave: (button: HTMLElement) => void;
}) {
  return (
    // present even while empty: screen readers only announce changes to regions they already know
    <ol aria-live={live} aria-relevant="additions text" className="flex flex-col gap-2 not-empty:mb-2">
      <AnimatePresence initial={false}>
        {records.map((record) => (
          <ToastItem key={record.id} record={record} paused={paused} onLeave={onLeave} />
        ))}
      </AnimatePresence>
    </ol>
  );
}

/** Shows `toast.*` messages: bottom of the screen on phones, bottom right on larger screens. */
export function Toaster() {
  const records = useToasts();
  const modal = useTopModal();
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [hidden, setHidden] = useState(false);
  const cameFrom = useRef<HTMLElement | null>(null);
  const [host] = useState(() => {
    const element = document.createElement('div');
    element.dataset.toastHost = '';
    return element;
  });

  // Everything outside a modal dialog is inert, so move into the top one while it is open.
  // Moving the node (not re-rendering elsewhere) keeps timers and live regions.
  useLayoutEffect(() => {
    (modal ?? document.body).appendChild(host);
  }, [modal, host]);
  useLayoutEffect(() => () => host.remove(), [host]);

  useEffect(() => {
    const onVisibility = () => setHidden(document.visibilityState === 'hidden');
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  // a dismissed toast cannot report that the pointer or focus left it
  if (records.length === 0 && (hovered || focused)) {
    setHovered(false);
    setFocused(false);
  }
  const paused = hovered || focused || hidden;

  // Removing a focused button fires no blur, which would leave every other toast paused.
  const leave = (button: HTMLElement) => {
    if (document.activeElement !== button) return;
    if (cameFrom.current?.isConnected) cameFrom.current.focus();
    else button.blur();
  };

  return createPortal(
    <LazyMotion features={loadMotionFeatures}>
      <MotionConfig reducedMotion="user">
        <section
          aria-label="Notifications"
          data-print="hide"
          onPointerEnter={() => setHovered(true)}
          onPointerLeave={() => setHovered(false)}
          onFocus={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) {
              cameFrom.current = event.relatedTarget as HTMLElement | null;
            }
            setFocused(true);
          }}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
          }}
          className="pointer-events-none fixed inset-x-3 bottom-[calc(var(--toast-offset,0px)+env(safe-area-inset-bottom,0px)+0.25rem)] z-(--z-toast) flex flex-col sm:right-4 sm:left-auto sm:w-96"
        >
          <ToastList
            records={records.filter((r) => r.tone === 'error')}
            live="assertive"
            paused={paused}
            onLeave={leave}
          />
          <ToastList
            records={records.filter((r) => r.tone !== 'error')}
            live="polite"
            paused={paused}
            onLeave={leave}
          />
        </section>
      </MotionConfig>
    </LazyMotion>,
    host,
  );
}
