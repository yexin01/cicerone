import {
  useEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { cn } from './cn.ts';
import { Input, type InputProps } from './Input.tsx';
import { useMergedRef } from './mergeRefs.ts';
import { useFloating } from './overlay/useFloating.ts';
import { Spinner } from './Spinner.tsx';

export interface ComboboxProps<T> extends Omit<
  InputProps,
  'value' | 'defaultValue' | 'onChange' | 'onSelect' | 'children' | 'type'
> {
  /** The text in the box (controlled). */
  inputValue: string;
  /** Typing, and choosing an option (with that option's label). Fetch suggestions from here. */
  onInputChange: (value: string) => void;
  options: readonly T[];
  getOptionKey: (option: T) => string;
  getOptionLabel: (option: T) => string;
  onSelect: (option: T) => void;
  renderOption?: (option: T, state: { active: boolean }) => ReactNode;
  loading?: boolean;
  loadingText?: string;
  /** Shown when there is text but no options. Leave undefined while the query is too short. */
  emptyText?: string | undefined;
  /** Pinned under the list, e.g. provider attribution. */
  footer?: ReactNode;
  /** Accessible name of the suggestion list. */
  listLabel?: string;
}

/**
 * ARIA 1.2 combobox with a listbox popup, for suggestions that arrive asynchronously. Focus stays
 * in the input, so the on-screen keyboard stays up while choosing.
 */
export function Combobox<T>({
  inputValue,
  onInputChange,
  options,
  getOptionKey,
  getOptionLabel,
  onSelect,
  renderOption,
  loading = false,
  loadingText = 'Searching',
  emptyText,
  footer,
  listLabel = 'Suggestions',
  ref: callerRef,
  onKeyDown,
  onBlur,
  onClick,
  disabled,
  readOnly,
  wrapperClassName,
  ...props
}: ComboboxProps<T>) {
  const id = useId();
  const listId = `${id}-list`;
  const inputRef = useRef<HTMLInputElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const ref = useMergedRef(inputRef, callerRef);
  const [wanted, setWanted] = useState(false);
  // new results invalidate the highlight; compare keys, as callers often build the array inline
  const signature = options.map(getOptionKey).join('\u0000');
  const [active, setActive] = useState({ signature, index: -1 });
  const activeIndex = active.signature === signature ? active.index : -1;

  const showEmpty = !loading && options.length === 0 && !!emptyText && inputValue.trim() !== '';
  const open = wanted && !disabled && !readOnly && (options.length > 0 || loading || showEmpty);
  const activeId = open && activeIndex >= 0 ? `${id}-option-${activeIndex}` : undefined;

  useFloating({
    open,
    anchorRef: inputRef,
    floatingRef: popupRef,
    side: 'bottom',
    align: 'start',
    offset: 6,
    matchWidth: true,
    maxHeight: 352,
  });

  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' });
  }, [activeId]);

  const highlight = (index: number) => setActive({ signature, index });

  const choose = (option: T) => {
    setWanted(false);
    highlight(-1);
    onInputChange(getOptionLabel(option));
    onSelect(option);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    const count = options.length;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      if (!open) {
        setWanted(true);
        highlight(count && !event.altKey ? (step > 0 ? 0 : count - 1) : -1);
      } else if (count) {
        highlight(activeIndex < 0 && step < 0 ? count - 1 : (activeIndex + step + count) % count);
      }
    } else if (event.key === 'Enter') {
      const option = open ? options[activeIndex] : undefined;
      if (option === undefined) return; // let the form submit
      event.preventDefault();
      choose(option);
    } else if (event.key === 'Escape') {
      // preventDefault keeps a surrounding dialog open while there is something to undo here
      if (open) {
        event.preventDefault();
        setWanted(false);
        highlight(-1);
      } else if (inputValue) {
        event.preventDefault();
        onInputChange('');
      }
    } else if (event.key === 'Tab') {
      setWanted(false);
    } else if (event.key === 'Home' || event.key === 'End') {
      highlight(-1); // caret keys belong to the text field
    }
  };

  const status = !open
    ? ''
    : loading
      ? loadingText
      : showEmpty
        ? emptyText
        : `${options.length} ${options.length === 1 ? 'suggestion' : 'suggestions'} available`;

  return (
    <div className={cn('w-full min-w-0', wrapperClassName)}>
      <Input
        {...props}
        ref={ref}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={activeId}
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        disabled={disabled}
        readOnly={readOnly}
        value={inputValue}
        onChange={(event: ChangeEvent<HTMLInputElement>) => {
          setWanted(true);
          highlight(-1);
          onInputChange(event.target.value);
        }}
        onClick={(event: MouseEvent<HTMLInputElement>) => {
          onClick?.(event);
          setWanted(true);
        }}
        onKeyDown={handleKeyDown}
        onBlur={(event: FocusEvent<HTMLInputElement>) => {
          onBlur?.(event);
          if (!popupRef.current?.contains(event.relatedTarget)) setWanted(false);
        }}
        trailing={
          loading ? (
            <span className="mr-1.5 flex">
              <Spinner size="sm" />
            </span>
          ) : (
            props.trailing
          )
        }
      />
      <div role="status" className="sr-only">
        {status}
      </div>
      <div
        ref={popupRef}
        popover="manual"
        hidden={!open}
        // keep focus (and the keyboard) in the input when the list or footer is pressed
        onMouseDown={(event) => event.preventDefault()}
        className={cn(
          'z-(--z-popover) flex-col overflow-hidden rounded-lg border border-border bg-surface-raised text-sm text-foreground shadow-md',
          open && 'flex animate-pop-in',
        )}
      >
        <ul
          id={listId}
          role="listbox"
          aria-label={listLabel}
          className="min-h-0 overflow-y-auto overscroll-contain p-1.5 empty:hidden"
        >
          {open
            ? options.map((option, index) => (
                <li
                  key={getOptionKey(option)}
                  id={`${id}-option-${index}`}
                  role="option"
                  aria-selected={index === activeIndex}
                  onPointerMove={() => index !== activeIndex && highlight(index)}
                  onClick={() => choose(option)}
                  className="flex min-h-10 cursor-pointer items-center gap-3 rounded-md px-2.5 py-1.5 aria-selected:bg-primary-subtle pointer-coarse:min-h-11"
                >
                  {renderOption
                    ? renderOption(option, { active: index === activeIndex })
                    : getOptionLabel(option)}
                </li>
              ))
            : null}
        </ul>
        {open && options.length === 0 ? (
          <div aria-hidden="true" className="flex items-center gap-2 px-4 py-3 text-muted-foreground">
            {loading ? <Spinner size="sm" /> : null}
            {loading ? loadingText : emptyText}
          </div>
        ) : null}
        {open && footer ? (
          <div className="shrink-0 border-t border-border px-4 py-2 text-xs text-muted-foreground">
            {footer}
          </div>
        ) : null}
      </div>
    </div>
  );
}
