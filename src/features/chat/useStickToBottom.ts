import { useCallback, useLayoutEffect, useRef, useState } from 'react';

/** Closer to the end than this counts as "reading the latest". */
const SLACK_PX = 48;

/**
 * Follows new content while the reader is at the end, and leaves them alone once they scroll up.
 * `content` is anything that changes when the content does.
 */
export function useStickToBottom(content: unknown) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const [away, setAway] = useState(false);

  const toEnd = useCallback(() => {
    const element = scrollRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, []);

  /** Back to the end, and follow again. */
  const follow = useCallback(() => {
    pinned.current = true;
    setAway(false);
    toEnd();
  }, [toEnd]);

  const onScroll = useCallback(() => {
    const element = scrollRef.current;
    if (!element) return;
    const near = element.scrollHeight - element.scrollTop - element.clientHeight < SLACK_PX;
    pinned.current = near;
    setAway(!near);
  }, []);

  useLayoutEffect(() => {
    if (pinned.current) toEnd();
  }, [content, toEnd]);

  // Content also grows without a render here: formatted text and pictures arrive later.
  useLayoutEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (pinned.current) toEnd();
    });
    for (const element of [scrollRef.current, contentRef.current]) if (element) observer.observe(element);
    return () => observer.disconnect();
  }, [toEnd]);

  return { scrollRef, contentRef, away, onScroll, follow };
}
