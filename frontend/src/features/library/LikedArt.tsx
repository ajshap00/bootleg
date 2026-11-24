import { Icon } from '../../ui/Icons';
import { cn } from '../../ui/cn';

/** The Liked Songs gradient, shared by its tile and the library hero. */
export const LIKED_GRADIENT = 'linear-gradient(145deg, #7c4dff 0%, #b24dff 45%, #ff5470 100%)';

/** Gradient tile with a heart; the identity of Liked Songs everywhere. */
export function LikedArt({ className, iconSize = 40 }: { className?: string; iconSize?: number }) {
  return (
    <div
      className={cn('flex aspect-square shrink-0 items-center justify-center text-white', className)}
      style={{ background: LIKED_GRADIENT }}
    >
      <Icon name="heart-filled" size={iconSize} />
    </div>
  );
}
