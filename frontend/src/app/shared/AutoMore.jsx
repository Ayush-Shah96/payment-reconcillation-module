'use client';
import { useEffect, useRef } from 'react';

/** Draws the next rows of a long table by itself as its end scrolls into view. No button, nothing to read. */
export default function AutoMore({ when, onMore }) {
  const ref = useRef(null);
  useEffect(() => {
    if (!when || !ref.current) return undefined;
    const watch = new IntersectionObserver(([entry]) => { if (entry.isIntersecting) onMore(); });
    watch.observe(ref.current);
    return () => watch.disconnect();
  });
  return when ? <div ref={ref} aria-hidden="true" className="h-px shrink-0" /> : null;
}
