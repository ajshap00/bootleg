import { springFrames } from '../../design/springFrames';

/**
 * Natural frequency of the line-to-line glide: a one-line move settles in about 450 ms, with no
 * overshoot. Line looks (opacity, scale) fade over the same span, so slide and look land together.
 */
export const GLIDE_OMEGA = 16;

const FRAME_MS = 1000 / 60;

const translate = (y: number) => `translate3d(0, ${y}px, 0)`;

/**
 * Moves an element's translateY toward a target on the compositor: WAAPI keyframes from a
 * critically damped spring, never a per-frame JS loop. A retarget mid-flight starts from where the
 * element is and at the speed it is moving, so lines that change quickly chain into one motion
 * instead of restarting from rest (which is what a CSS transition or a fresh spring does).
 */
export class Glide {
  private rest = 0;
  private anim: Animation | null = null;
  private frames: number[] = [];

  constructor(private readonly el: HTMLElement) {}

  /** Where the element is right now and how fast it moves (px, px/s), read off the running keyframes. */
  sample(): { y: number; v: number } {
    const anim = this.anim;
    const time = anim?.currentTime;
    if (!anim || anim.playState !== 'running' || typeof time !== 'number') return { y: this.rest, v: 0 };
    const frames = this.frames;
    const at = time / FRAME_MS;
    const i = Math.min(Math.floor(at), frames.length - 1);
    const y0 = frames[i] ?? this.rest;
    const y1 = frames[Math.min(i + 1, frames.length - 1)] ?? this.rest;
    return { y: y0 + (y1 - y0) * (at - i), v: (y1 - y0) * 60 };
  }

  /**
   * Glide to `to`. `from` restarts the motion at another offset (the full view's scroll swap) while
   * keeping the current speed; `instant` places it with no motion (reduced motion, first layout).
   */
  to(to: number, { from, instant = false }: { from?: number; instant?: boolean } = {}): void {
    const now = this.sample();
    const start = from ?? now.y;
    this.stop();
    this.rest = to;
    this.el.style.transform = translate(to);
    if (instant || (Math.abs(start - to) < 0.5 && Math.abs(now.v) < 20)) return;
    const { frames, duration } = springFrames(start, to, now.v, { omega: GLIDE_OMEGA });
    this.frames = frames;
    const anim = this.el.animate(
      frames.map((y) => ({ transform: translate(y) })),
      { duration, easing: 'linear' },
    );
    anim.onfinish = () => {
      if (this.anim === anim) this.anim = null;
    };
    this.anim = anim;
  }

  /** Stops where it rests (the running keyframes drop away). */
  stop(): void {
    this.anim?.cancel();
    this.anim = null;
  }
}
