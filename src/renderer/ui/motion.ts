import { useReducedMotion } from 'motion/react';

export function useReadingMotion() {
  const reducedMotion = useReducedMotion();
  return {
    reducedMotion: Boolean(reducedMotion),
    // Reading surfaces keep text in place. Spatial motion belongs to the
    // containing drawer, rather than every message, toolbar, and status.
    enter: { opacity: reducedMotion ? 1 : 0 },
    exit: { opacity: 0 },
    transition: reducedMotion
      ? { duration: 0 }
      : { duration: 0.16, ease: [0.22, 1, 0.36, 1] as const },
    drawerTransition: reducedMotion
      ? { duration: 0 }
      : { duration: 0.24, ease: [0.22, 1, 0.36, 1] as const }
  };
}

export function readingScrollBehavior(behavior: ScrollBehavior = 'smooth'): ScrollBehavior {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : behavior;
}
