/** Up to 4 distinct artwork urls from tracks, in order. */
export function mosaicFrom(urls: readonly (string | null | undefined)[]): string[] {
  return [...new Set(urls.filter((u): u is string => !!u))].slice(0, 4);
}
