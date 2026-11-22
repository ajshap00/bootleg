from app.mixtape_parse import chapters_to_entries, entries_to_tracks, normalize_entry, parse_timestamps
from app.schemas import MixtapeEntry


def starts(entries):
    return [e.start for e in entries]


def titles(entries):
    return [e.title for e in entries]


def test_plain_mmss_with_and_without_separator():
    d = "Tracklist:\n0:00 Intro\n03:45 - Track Two\n7:30 – Track Three\n"
    e = parse_timestamps(d, 600)
    assert starts(e) == [0, 225, 450]
    assert titles(e) == ["Intro", "Track Two", "Track Three"]


def test_hmmss_timestamps():
    d = "0:00 One\n58:20 Two\n1:02:03 Three\n1:10:04 Four"
    assert starts(parse_timestamps(d, 5000)) == [0, 3500, 3723, 4204]


def test_numbered_with_trailing_timestamp():
    d = "1. Track One 0:00\n2. Track Two 3:10\n3) Track Three 6:20"
    e = parse_timestamps(d)
    assert titles(e) == ["Track One", "Track Two", "Track Three"]
    assert starts(e) == [0, 190, 380]


def test_numbered_with_leading_timestamp():
    d = "01. 0:00 First\n02. 2:00 Second"
    assert titles(parse_timestamps(d)) == ["First", "Second"]


def test_bracketed_timestamps():
    d = "[0:00] Intro\n[1:02:03] Outro\n(2:00:00) Bonus"
    assert starts(parse_timestamps(d)) == [0, 3723, 7200]


def test_trailing_parenthesized_timestamp():
    d = "Song One (0:00)\nSong Two (4:10)\nSong Three [8:20]"
    e = parse_timestamps(d)
    assert titles(e) == ["Song One", "Song Two", "Song Three"]
    assert starts(e) == [0, 250, 500]


def test_artist_title_split_and_cleaning():
    d = "0:00 Lil Wayne - A Milli (Official Video)\n3:41 Drake – Started From The Bottom [HD]"
    e = parse_timestamps(d)
    assert (e[0].artist, e[0].title) == ("Lil Wayne", "A Milli")
    assert (e[1].artist, e[1].title) == ("Drake", "Started From The Bottom")


def test_time_ranges_use_the_first_timestamp():
    d = "0:00 - 3:00 First\n3:00 - 6:10 Second"
    e = parse_timestamps(d)
    assert titles(e) == ["First", "Second"] and starts(e) == [0, 180]


def test_ignores_chatter_and_urls():
    d = "Follow me on insta!\n0:00 Intro\nhttps://example.com/watch?t=1:00\n2:00 Second\nLike & subscribe"
    assert titles(parse_timestamps(d)) == ["Intro", "Second"]


def test_rejects_fewer_than_two_entries():
    assert parse_timestamps("0:00 Only one") == []
    assert parse_timestamps("") == []
    assert parse_timestamps(None) == []


def test_rejects_non_increasing_starts():
    assert parse_timestamps("0:00 A\n5:00 B\n3:00 C") == []
    assert parse_timestamps("0:00 A\n0:00 B") == []


def test_drops_entries_past_duration():
    e = parse_timestamps("0:00 A\n1:00 B\n99:00 C", duration=300)
    assert titles(e) == ["A", "B"]


def test_chapters_conversion():
    e = chapters_to_entries([("Intro", 0), ("Artist - Song", 95.0), ("Outro", 200)])
    assert starts(e) == [0, 95, 200]
    assert (e[1].artist, e[1].title) == ("Artist", "Song")
    assert chapters_to_entries([("Only", 0)]) == []


def test_entries_to_tracks_segments():
    e = [MixtapeEntry(title="A", start=0), MixtapeEntry(title="B", artist="X", start=100.4)]
    t = entries_to_tracks(e, video_id="vid123", duration=300, default_artist="DJ", artwork_url="https://i.ytimg.com/vi/vid123/hq.jpg")
    assert [x.id for x in t] == ["vid123@0", "vid123@100"]
    assert (t[0].segment_start, t[0].segment_end, t[0].duration) == (0, 100.4, 100.4)
    assert t[1].segment_end == 300 and t[1].artist == "X" and t[0].artist == "DJ"
    assert all(x.video_id == "vid123" and x.parent_video_id == "vid123" for x in t)
    assert t[0].artwork_url.startswith("/api/img?u=")


def test_normalize_entry_keeps_explicit_artist():
    kept = normalize_entry(MixtapeEntry(title="A - B", artist="Me", start=1))
    assert (kept.artist, kept.title) == ("Me", "A - B")
    split = normalize_entry(MixtapeEntry(title="Me - Song (Official Audio)", start=1))
    assert (split.artist, split.title) == ("Me", "Song")
