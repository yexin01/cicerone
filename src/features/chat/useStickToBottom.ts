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

  const nearEnd = () => {
    const element = scrollRef.current;
    return !element || element.scrollHeight - element.scrollTop - element.clientHeight < SLACK_PX;
  };

  const onScroll = useCallback(() => {
    pinned.current = nearEnd();
    setAway(!pinned.current);
  }, []);

  /**
   * The reader is about to look at something: stop following before the content moves. A wheel
   * turned upwards says so before the scroll is reported, and a disclosure grows the content under
   * the finger that opened it.
   */
  const onWheel = useCallback((event: { deltaY: number }) => {
    if (event.deltaY < 0) pinned.current = false;
  }, []);
  const onClickCapture = useCallback((event: { target: EventTarget }) => {
    if (event.target instanceof Element && event.target.closest('[aria-expanded]')) pinned.current = false;
  }, []);

  useLayoutEffect(() => {
    if (pinned.current) toEnd();
  }, [content, toEnd]);

  // Content also grows without a render here: formatted text and pictures arrive later.
  useLayoutEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (pinned.current) toEnd();
      else setAway(!nearEnd());
    });
    for (const element of [scrollRef.current, contentRef.current]) if (element) observer.observe(element);
    return () => observer.disconnect();
  }, [toEnd]);

  return { scrollRef, contentRef, away, onScroll, onWheel, onClickCapture, follow };
}
