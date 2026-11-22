import { motion } from 'motion/react';
import type { Track } from '../../api/types';
import { useToggleLike } from '../../api/mutations';
import { useIsLiked } from '../../api/queries';
import { springs, useIsReducedMotion } from '../../design/motion';
import { Icon } from '../../ui/Icons';
import { Pressable } from '../../ui/Pressable';
import { cn } from '../../ui/cn';

export interface LikeButtonProps {
  track: Track;
  /** Icon size in px; the tap target stays 44x44. */
  size?: number;
  className?: string;
}

/** Heart toggle. Liking pops the icon with a spring (transform only); unliking just settles. */
export function LikeButton({ track, size = 22, className }: LikeButtonProps) {
  const liked = useIsLiked(track.id);
  const { toggle } = useToggleLike();
  const reduce = useIsReducedMotion();
  return (
    <Pressable
      aria-label={liked ? 'Unlike' : 'Like'}
      aria-pressed={liked}
      pressScale={0.88}
      onClick={(e) => {
        e.stopPropagation();
        toggle(track);
      }}
      className={cn(
        'inline-flex min-h-11 min-w-11 items-center justify-center rounded-full transition-colors duration-150',
        liked ? 'text-accent' : 'text-fg-2 hover:text-fg',
        className,
      )}
    >
      <motion.span
        className="flex"
        initial={false}
        animate={{ scale: liked && !reduce ? [1, 1.4, 1] : 1 }}
        transition={liked ? { duration: 0.38, times: [0, 0.4, 1], ease: 'easeOut' } : springs.snappy}
      >
        <Icon name={liked ? 'heart-filled' : 'heart'} size={size} />
      </motion.span>
    </Pressable>
  );
}
