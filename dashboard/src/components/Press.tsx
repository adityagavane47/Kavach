'use client';

import { forwardRef } from 'react';
import { motion, type HTMLMotionProps } from 'motion/react';
import Link from 'next/link';
import { PRESS } from '@/lib/motion';

/** Button that scales to 0.97 on press. */
export const PressButton = forwardRef<HTMLButtonElement, HTMLMotionProps<'button'>>(function PressButton(props, ref) {
  return <motion.button ref={ref} whileTap={props.disabled ? undefined : { scale: 0.97 }} transition={PRESS} {...props} />;
});

export const MotionLink = motion.create(Link);
export { PRESS };
