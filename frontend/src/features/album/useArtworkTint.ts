import { useEffect, useState } from 'react';
import { extractColors } from '../../player/color';

/** Dominant artwork color as an "r g b" triplet for `rgb(... / a)`, or null until known. */
export function useArtworkTint(url: string | null | undefined): string | null {
  const [tint, setTint] = useState<{ url: string; rgb: string } | null>(null);
  useEffect(() => {
    if (!url) return;
    let live = true;
    void extractColors(url).then((c) => {
      if (live) setTint({ url, rgb: c.dominant.join(' ') });
    });
    return () => {
      live = false;
    };
  }, [url]);
  return url && tint?.url === url ? tint.rgb : null;
}
