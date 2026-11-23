import pytest

from app.titles import clean_channel, clean_title, detect_labels


@pytest.mark.parametrize(
    "raw,channel,expected",
    [
        ("Lil Wayne - A Milli [Official Music Video] HD", "LilWayneVEVO", ("A Milli", "Lil Wayne")),
        ("Drake – God's Plan (Official Audio) | OVO Sound", "Drake", ("God's Plan", "Drake")),
        ("Song Name (Lyrics) 🔥🔥", "Some Artist - Topic", ("Song Name", "Some Artist")),
        ('"Kendrick Lamar" - HUMBLE. (Visualizer)', "x", ("HUMBLE.", "Kendrick Lamar")),
        ("Travis Scott - goosebumps ft. Kendrick Lamar (Official Video)", "TravisScottVEVO",
         ("goosebumps ft. Kendrick Lamar", "Travis Scott")),
        ("Artist - Song (feat. Someone) [HQ]", "c", ("Song (feat. Someone)", "Artist")),
        ("Artist - Song - Remix (Official Video)", "c", ("Song - Remix", "Artist")),
        ("Just A Title 4K", "Chan - Topic", ("Just A Title", "Chan")),
        ("Artist — Title (Lyric Video)", "c", ("Title", "Artist")),
        ("Artist - Song (Remastered 2009)", "c", ("Song (Remastered 2009)", "Artist")),
        ("   Spaced    Out   -   Title  ", "c", ("Title", "Spaced Out")),
    ],
)
def test_clean_title(raw, channel, expected):
    assert clean_title(raw, channel) == expected


def test_clean_title_falls_back_to_channel_artist():
    assert clean_title("Dedication 2 Full Mixtape HQ", "DJ Drama") == ("Dedication 2 Full Mixtape", "DJ Drama")


def test_clean_title_never_returns_empty_title():
    title, _ = clean_title("(Official Video)", "Chan")
    assert title


@pytest.mark.parametrize(
    "channel,expected",
    [("Lil Wayne - Topic", "Lil Wayne"), ("LilWayneVEVO", "Lil Wayne"), ("Drake VEVO", "Drake"), ("Plain", "Plain"), (None, "")],
)
def test_clean_channel(channel, expected):
    assert clean_channel(channel) == expected


def L(title, channel="", description="", duration=200.0, song=False):
    return detect_labels(title, channel, description, duration, song)


def test_official_sources():
    assert "official" in L("x", song=True)
    assert "official" in L("x", channel="Artist - Topic")
    assert "official" in L("x", channel="DrakeVEVO")
    assert "official" in L("Song (Official Video)")
    assert "official" not in L("Song (Unofficial Video)")


def test_mixtape_by_title_and_by_duration_with_tracklist():
    assert "mixtape" in L("Dedication 2 (Full Mixtape)")
    assert "mixtape" in L("Best of", duration=3600, description="0:00 a\n3:00 b\n6:00 c")
    assert "mixtape" not in L("Best of", duration=3600, description="no times here")
    assert "mixtape" not in L("Short", duration=300, description="0:00 a\n3:00 b\n6:00 c")


def test_other_labels():
    assert L("Song (Live at MSG)") == ["live"]
    assert L("Song Remix") == ["remix"]
    assert L("Song (Sped Up)") == ["sped_up"]
    assert "sped_up" in L("Song nightcore")
    assert L("Song slowed + reverb") == ["slowed"]
    assert L("Song (Fan Made)") == ["fan_made"]
    assert "fan_made" in L("Song AI cover")
    assert "fan_made" not in L("Ai Otsuka - Song")
    assert L("Song (CDQ)") == ["leak"]
    assert "leak" in L("Unreleased snippet")
    assert "live" not in L("Alive and well")


def test_label_order_is_stable():
    assert L("Live remix leak", song=True) == ["official", "live", "remix", "leak"]


def test_primary_artist_keeps_joined_band_names():
    from app.titles import primary_artist as p

    assert p("Tyler, The Creator") == "Tyler, The Creator"
    assert p("Tyler, The Creator, Kali Uchis") == "Tyler, The Creator"
    assert p("Earth, Wind & Fire") == "Earth, Wind & Fire"
    assert p("Kool & the Gang") == "Kool & the Gang"
    assert p("Lil Wayne, Drake") == "Lil Wayne"
    assert p("Drake & Future") == "Drake"
    assert p("Lil Wayne ft. Drake") == "Lil Wayne"
