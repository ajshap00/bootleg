import { useNavigate } from 'react-router';

export const statsPath = {
  artist: (key: string, search: string) => `/stats/artist/${encodeURIComponent(key)}${search}`,
  album: (key: string, search: string) => `/stats/album/${encodeURIComponent(key)}${search}`,
  genre: (genre: string, search: string) => `/stats/genre/${encodeURIComponent(genre)}${search}`,
};

export const PAGE = 'mx-auto w-full max-w-[1120px] pb-10 lg:px-8';

export const LINK_PILL =
  'fill-glass inline-flex min-h-11 items-center gap-1.5 rounded-full px-4 text-caption font-semibold text-fg';

/** Back to wherever the user came from; straight to /stats (keeping the range) on a cold load. */
export function useBack(search: string) {
  const navigate = useNavigate();
  return () => {
    const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
    if (idx > 0) void navigate(-1);
    else void navigate(`/stats${search}`);
  };
}

