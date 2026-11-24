import { useState } from 'react';
import type { CSSProperties } from 'react';
import { motion } from 'motion/react';
import { ambient, fadeFast, useIsReducedMotion } from '../design/motion';
import { toBackdrop, useArtworkColors } from './color';
import type { ArtworkColors } from './color';

/**
 * Two stacked layers styled from the current artwork colours. A new artwork
 * fades the back layer in over the front one, so only opacity animates.
 */
export function ArtworkCrossfade({ layerStyle }: { layerStyle: (c: ArtworkColors) => CSSProperties }) {
  const colors = useArtworkColors((s) => s.colors);
  const reduce = useIsReducedMotion();
  const [state, setState] = useState(() => ({ layers: [colors, colors] as ArtworkColors[], front: 0, key: colors.key }));
  if (state.key !== colors.key) {
    const back = 1 - state.front;
    const layers = state.layers.slice();
    layers[back] = colors;
    setState({ layers, front: back, key: colors.key });
  }
  return state.layers.map((c, i) => (
    <motion.div
      key={i}
      className="absolute inset-0"
      style={layerStyle(c)}
      initial={false}
      animate={{ opacity: state.front === i ? 1 : 0 }}
      transition={reduce ? fadeFast : ambient}
    />
  ));
}

const rgb = (c: readonly [number, number, number]) => `${c[0]} ${c[1]} ${c[2]}`;

function washStyle(c: ArtworkColors): CSSProperties {
  // toBackdrop caps lightness at 0.32; with these alphas even a yellow peak keeps fg-2 text >= 4.5:1.
  const a = rgb(toBackdrop(c.dominant));
  const b = rgb(toBackdrop(c.secondary));
  return {
    // Corner glows over a top-to-bottom wash of the artwork colour, so the page never reads as flat black.
    background: [
      `radial-gradient(60% 42% at 14% 0%, rgb(${a} / 0.5), transparent 72%)`,
      `radial-gradient(55% 38% at 92% 4%, rgb(${b} / 0.42), transparent 74%)`,
      `linear-gradient(180deg, rgb(${a} / 0.42) 0%, rgb(${a} / 0.26) 30%, rgb(${b} / 0.15) 65%, rgb(${b} / 0.08) 100%)`,
    ].join(', '),
  };
}

/**
 * Fixed page backdrop tinted by the current artwork (brand colours when idle).
 * Pre-rendered gradients on one oversized layer that drifts by transform only:
 * no live blur, so glass chrome above it stays cheap to composite.
 */
export function AmbientWash() {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 -z-10 overflow-hidden bg-bg"
      // Off-black base, a shade lighter at the top, under the artwork wash.
      style={{ backgroundImage: 'linear-gradient(180deg, #18181e 0%, #121216 50%, #0e0e12 100%)' }}
    >
      <div
        className="absolute -inset-[12%] will-change-transform"
        style={{ animation: 'ambient-drift 40s ease-in-out infinite alternate' }}
      >
        <ArtworkCrossfade layerStyle={washStyle} />
      </div>
      {/* Faint pool of the accent under the bottom chrome. */}
      <div
        className="absolute inset-x-0 bottom-0 h-[45%]"
        style={{ background: 'radial-gradient(70% 60% at 50% 110%, rgb(var(--accent-rgb) / 0.12), transparent 70%)' }}
      />
    </div>
  );
}
