import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import type { Mixtape, MixtapeEntry, Track } from '../../api/types';
import { toast } from '../../ui/toast';

export const mixtapeKey = (videoId: string) => ['mixtape', videoId] as const;
const path = (videoId: string) => `/api/mixtape/${encodeURIComponent(videoId)}`;

export function useMixtape(videoId: string | undefined) {
  return useQuery({
    queryKey: mixtapeKey(videoId ?? ''),
    queryFn: () => api.get<Mixtape>(path(videoId ?? '')),
    enabled: Boolean(videoId),
    staleTime: 5 * 60_000,
  });
}

/** One Track covering the whole video, for mixtapes without a tracklist. */
export function wholeTrack(m: Mixtape): Track {
  return {
    id: m.videoId,
    videoId: m.videoId,
    source: m.videoId.startsWith('sc:') ? 'soundcloud' : 'youtube',
    title: m.title,
    originalTitle: m.title,
    artist: m.artist,
    duration: m.duration,
    artworkUrl: m.artworkUrl,
    labels: ['mixtape'],
  };
}

/** Mirror of the server's expansion, used only for the optimistic write. */
function expand(m: Mixtape, entries: MixtapeEntry[]): Track[] {
  return entries.map((e, i) => {
    const end = entries[i + 1]?.start ?? m.duration;
    const start = Math.floor(e.start);
    return {
      ...wholeTrack(m),
      id: `${m.videoId}@${start}`,
      title: e.title,
      originalTitle: e.title,
      artist: e.artist || m.artist,
      duration: Math.max(0, end - e.start),
      segmentStart: start,
      segmentEnd: end,
      parentVideoId: m.videoId,
    };
  });
}

interface Ctx {
  previous: Mixtape | undefined;
}

function useMixtapeMutation<V>(videoId: string, fn: (v: V) => Promise<Mixtape>, optimistic: (m: Mixtape, v: V) => Mixtape | null, error: string) {
  const qc = useQueryClient();
  const key = mixtapeKey(videoId);
  return useMutation<Mixtape, Error, V, Ctx>({
    mutationFn: fn,
    onMutate: async (v) => {
      await qc.cancelQueries({ queryKey: key });
      const previous = qc.getQueryData<Mixtape>(key);
      const next = previous ? optimistic(previous, v) : null;
      if (next) qc.setQueryData(key, next);
      return { previous };
    },
    onError: (e, _v, ctx) => {
      if (ctx?.previous) qc.setQueryData(key, ctx.previous);
      toast(e.message || error);
    },
    onSuccess: (m) => qc.setQueryData(key, m),
    onSettled: () => void qc.invalidateQueries({ queryKey: key }),
  });
}

/** PUT the edited tracklist; optimistic with rollback. */
export function useSaveTracklist(videoId: string) {
  return useMixtapeMutation<MixtapeEntry[]>(
    videoId,
    (entries) => api.put<Mixtape>(path(videoId), { entries }),
    (m, entries) => ({ ...m, source: 'manual', entries, tracks: expand(m, entries) }),
    "Couldn't save tracklist",
  );
}

/** DELETE the manual edit; the server re-detects. */
export function useResetTracklist(videoId: string) {
  return useMixtapeMutation<void>(videoId, () => api.del<Mixtape>(path(videoId)), () => null, "Couldn't reset tracklist");
}
