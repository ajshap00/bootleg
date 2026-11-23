---
version: 1
slug: "frontend-src-features-home-homepage-tsx"
primary_target: "frontend/src/features/home/HomePage.tsx"
related_targets: []
---

# Home surface

Scope: `/` home. Mode: Operate (a music app's start screen, opened many times a day). Established world: dark glass, accent follows the playing song's artwork. Code-led. Owner answers inferred from the brief (no question tool in this run).

Constraints: no single songs on home; card tap opens, accent button plays the whole collection; no shared-element morphs; instant paint from the persisted query cache, no blocking network.

## Direction contract
seed: none (pinned)

THESIS: Home opens on the one record you'll want next, lit by its own artwork, then a dense bento of quick picks, then shelves paced by scale. It refuses the uniform stack of identical same-size shelves under a greeting.

OWN-WORLD: near-black ground, blur-free glass fills, the song-following accent on every play control. The hero alone is tinted from its own cover through a local colour variable. Brand: the reel-B mark and a heavy authored all-caps BOOTLEG wordmark whose OO are tape reels.

STORY: open, see what to resume, press play; scroll to see your artists, what they just released, and what you have not played in months.

FIRST VIEWPORT: phone 390: mark plus greeting, a full-width hero with big cover, title, context and a "Jump back in" play pill, then the top of the quick grid. Desktop 1440: bento, hero left and an eight-tile quick grid right, the first shelf visible.

SIGNATURE: the hero's cover colour bleeds into its panel; the new-releases shelf uses larger cards with a date stamp.

MOTION: one staggered rise on the first home visit of a session; hover lift on desktop cards; press scale everywhere. Reduced motion: no movement.
