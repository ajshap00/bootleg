# Catalog (album, artist, YouTube playlist pages)

Search results open album, artist and YouTube playlist pages; tracks play from them.

## Sub-features
- `catalog-album` `/album/<browseId>`: header, track list, compact sticky header on scroll, Back restores search scroll.
- `catalog-artist` `/artist/<browseId>`: hero, Top songs, Albums shelf.
- `catalog-ytplaylist` `/ytplaylist/<id>`: same view as album.

## Driving it
Journey `catalog` (`harness/run.sh catalog`). Needs vite dev (`BOOTLEG_API=http://127.0.0.1:<backend> npm run dev -- --port <VERIFY_PORT vite>`), `BASE_URL` = vite URL, internet. Evidence in `evidence/<RUN>/catalog/`: `{mobile,desktop}-search-results`, `-album-top`, `-album-scrolled`, `-search-restored`, `-artist`.
- Album link: `a[href^="/album/"]`; artist link: `a[href^="/artist/"]`; track rows are buttons named `Play <title> by <artist>`.
- Scroll is the window's (`window.scrollY`).

## Gotchas
- Results change over time; assert structure not strings.
- Shared-element morphs are not asserted, only screenshotted after settle.
