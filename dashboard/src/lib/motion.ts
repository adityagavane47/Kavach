import type { Transition } from 'motion/react';

/** Global spring: stiffness ~120, damping ~20. */
export const SPRING: Transition = { type: 'spring', stiffness: 120, damping: 20 };
/** Press feedback needs to feel immediate, so it uses a stiffer spring. */
export const PRESS: Transition = { type: 'spring', stiffness: 500, damping: 30 };
