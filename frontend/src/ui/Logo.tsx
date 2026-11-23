import { BRAND_TILE, bPath, markGlyph, wordmark } from '../brand/geometry';
import { cn } from './cn';

const MARK = markGlyph(18, 24);
const MARK_D = bPath(MARK.glyph);
const WORD = wordmark();


/** The reel-B glyph alone, in currentColor. */
export function LogoGlyph({ size = 24, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className}>
      <path fillRule="evenodd" transform={`scale(${MARK.scale})`} d={MARK_D} />
    </svg>
  );
}

/**
 * The app mark, as on the home-screen icon: the white reel B on the brand gradient tile.
 * `size` is the tile edge in px; the glyph takes about two thirds of it.
 */
export function LogoMark({ size = 32, className }: { size?: number; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn('inline-flex shrink-0 items-center justify-center text-[#fffbfc]', className)}
      style={{ ...BRAND_TILE, width: size, height: size, borderRadius: size * 0.225 }}
    >
      <LogoGlyph size={Math.round(size * 0.86)} />
    </span>
  );
}

/** "BOOTLEG" drawn as paths (no font), in currentColor. `height` is the cap height in px. */
export function Wordmark({ height = 18, className, title = 'BOOTLEG' }: { height?: number; className?: string; title?: string | null }) {
  const vbH = 19;
  return (
    <svg
      height={(height * vbH) / 18}
      viewBox={`0 -0.5 ${WORD.width} ${vbH}`}
      fill="currentColor"
      role={title ? 'img' : undefined}
      aria-label={title ?? undefined}
      aria-hidden={title ? undefined : true}
      className={cn('block shrink-0', className)}
    >
      {WORD.paths.map((d, i) => (
        <path key={i} fillRule="evenodd" d={d} />
      ))}
    </svg>
  );
}
