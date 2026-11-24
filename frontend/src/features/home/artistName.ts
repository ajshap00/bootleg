// Pure helpers for naming artists from a song's credit line. No imports, so node tests can load it.

const fold = (s: string) => s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/**
 * Separators that start another credited artist: "feat."/"ft."/"featuring"/"with", " x ", and " & " or
 * ", " unless an article follows ("Tyler, The Creator", "Bob Marley & The Wailers" are one name).
 */
const SEPARATOR = /\s+(?:feat\.?|ft\.?|featuring|with)\s+|\s+x\s+|\s+&(?!\s*(?:the|a|an)\s)\s+|,(?!\s*(?:the|a|an)\s)\s*/i;

/**
 * The first credited artist: "Birdman, Lil Wayne" -> "Birdman" (the artistId belongs to them).
 * `known` is that artist's real name when cached (their artist page): it wins whenever the credit starts with it,
 * so names with separators inside ("Earth, Wind & Fire") stay whole.
 */
export function primaryArtist(credit: string, known?: string | null): string {
  if (known && fold(credit).startsWith(fold(known))) return known;
  return credit.split(SEPARATOR)[0]?.trim() || credit;
}

/** Same album under different ids (YouTube lists editions and uploads separately): folded title + first artist. */
export function albumIdentity(title: string, artist: string | null | undefined): string | null {
  const a = artist ? fold(primaryArtist(artist)) : '';
  const t = fold(title);
  return a && t ? `${t}|${a}` : null;
}
