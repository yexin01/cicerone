import { useCallback, useLayoutEffect, useRef, type ComponentProps, type FormEvent } from 'react';
import { cn } from './cn.ts';
import { controlClass, useFieldControl } from './fieldContext.ts';
import { useMergedRef } from './mergeRefs.ts';

export interface TextareaProps extends ComponentProps<'textarea'> {
  /** Grow with the text, up to `maxRows`. */
  autoGrow?: boolean;
  maxRows?: number;
}

function fit(element: HTMLTextAreaElement, maxRows: number): void {
  element.style.height = 'auto';
  const style = getComputedStyle(element);
  const line = parseFloat(style.lineHeight) || 20;
  const chrome =
    parseFloat(style.paddingTop) +
    parseFloat(style.paddingBottom) +
    parseFloat(style.borderTopWidth) +
    parseFloat(style.borderBottomWidth);
  const border = element.offsetHeight - element.clientHeight;
  const max = line * maxRows + (chrome || 0);
  const wanted = element.scrollHeight + border;
  element.style.height = `${Math.min(wanted, max)}px`;
  element.style.overflowY = wanted > max ? 'auto' : 'hidden';
}

export function Textarea({
  autoGrow = false,
  maxRows = 8,
  rows = 3,
  className,
  onInput,
  ref: callerRef,
  ...props
}: TextareaProps) {
  const control = useFieldControl(props);
  const inner = useRef<HTMLTextAreaElement>(null);
  const ref = useMergedRef(inner, callerRef);

  const resize = useCallback(() => {
    if (autoGrow && inner.current) fit(inner.current, maxRows);
  }, [autoGrow, maxRows]);

  // controlled values change without an input event (a cleared chat box, a prefilled brief)
  useLayoutEffect(resize, [resize, props.value]);

  return (
    <textarea
      {...control}
      ref={ref}
      rows={rows}
      onInput={(event: FormEvent<HTMLTextAreaElement>) => {
        resize();
        onInput?.(event as never);
      }}
      className={cn(
        controlClass,
        'px-3 py-2.5 leading-normal',
        autoGrow ? 'resize-none' : 'resize-y',
        className,
      )}
    />
  );
}
