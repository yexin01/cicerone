import { ChevronDown } from 'lucide-react';
import { AnimatePresence, LazyMotion, m, MotionConfig } from 'motion/react';
import { useId, useState, type ElementType, type ReactNode } from 'react';
import { cn } from './cn.ts';
import { transitions } from './motion.ts';
import { loadMotionFeatures } from './motionFeatures.ts';

export interface CollapsibleProps {
  /** Content of the toggle button. */
  title: ReactNode;
  children: ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Wrap the toggle in a heading of this level. */
  headingLevel?: 2 | 3 | 4;
  /** Keep the content in the DOM while closed. */
  keepMounted?: boolean;
  className?: string;
  triggerClassName?: string;
  contentClassName?: string;
}

/** A button that shows and hides a section. */
export function Collapsible({
  title,
  children,
  open: controlled,
  defaultOpen = false,
  onOpenChange,
  headingLevel,
  keepMounted = false,
  className,
  triggerClassName,
  contentClassName,
}: CollapsibleProps) {
  const [uncontrolled, setUncontrolled] = useState(defaultOpen);
  const open = controlled ?? uncontrolled;
  const id = useId();
  const toggle = () => {
    setUncontrolled(!open);
    onOpenChange?.(!open);
  };

  const button = (
    <button
      type="button"
      id={`${id}-trigger`}
      aria-expanded={open}
      aria-controls={`${id}-content`}
      onClick={toggle}
      className={cn(
        'flex w-full min-h-11 items-center justify-between gap-3 rounded-md text-left font-semibold',
        triggerClassName,
      )}
    >
      <span className="min-w-0 flex-1">{title}</span>
      <ChevronDown
        aria-hidden="true"
        className={cn('size-4 shrink-0 text-muted-foreground transition-transform', open && 'rotate-180')}
      />
    </button>
  );
  const Heading = headingLevel ? (`h${headingLevel}` as ElementType) : null;

  return (
    <LazyMotion features={loadMotionFeatures}>
      <MotionConfig reducedMotion="user">
        <div className={cn('min-w-0', className)}>
          {Heading ? <Heading className="text-base">{button}</Heading> : button}
          <div id={`${id}-content`} hidden={keepMounted && !open}>
            <AnimatePresence initial={false}>
              {open || keepMounted ? (
                <m.div
                  key="content"
                  initial={{ height: 0, opacity: 0 }}
                  animate={open ? { height: 'auto', opacity: 1 } : { height: 0, opacity: 0 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={transitions.base}
                  className="overflow-hidden"
                  inert={!open}
                >
                  <div className={cn('pt-1 pb-3', contentClassName)}>{children}</div>
                </m.div>
              ) : null}
            </AnimatePresence>
          </div>
        </div>
      </MotionConfig>
    </LazyMotion>
  );
}
