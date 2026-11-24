interface Entry {
  entryId: number;
  track: { id: string };
}

/**
 * The playlist entry for the playing track: the one it was queued from when that is still in the
 * playlist (duplicates of a track differ only by entry), else the first entry with the track.
 */
export function playlistEntryFor<E extends Entry>(entries: readonly E[], trackId: string, entryId: number | undefined): E | undefined {
  const exact = entryId !== undefined ? entries.find((e) => e.entryId === entryId && e.track.id === trackId) : undefined;
  return exact ?? entries.find((e) => e.track.id === trackId);
}
