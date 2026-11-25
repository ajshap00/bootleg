"""Name and title matching across scripts, collaboration splitting and label heuristics."""
from app import catalog_merge as cm
from app import genius as g
from app import lyrics as l
from app import spotify_match as sm
from app.titles import detect_labels, primary_artist
from app.unofficial_match import norm, toks


# ---------------------------------------------------------------- non-Latin titles

def test_lyrics_titles_in_other_scripts_compare_by_their_letters():
    assert not l._title_matches("Другая песня", l._norm_title("Привет"))
    assert l._title_matches("Привет", l._norm_title("Привет"))
    assert l._norm("Мумий Тролль") == "мумий тролль"


def test_lyrics_artists_in_other_scripts_match_only_themselves():
    assert l._artist_matches("Земфира", "Земфира")
    assert not l._artist_matches("Земфира", "Сплин")


def test_genius_title_key_keeps_japanese_and_rejects_another_song():
    hit = {"title": "群青", "primary_artist": {"name": "YOASOBI"}}
    assert g._title_key("夜に駆ける") == "夜に駆ける"
    assert not g._song_matches(hit, "夜に駆ける", "YOASOBI")
    assert g._song_matches({"title": "夜に駆ける", "primary_artist": {"name": "YOASOBI"}}, "夜に駆ける", "YOASOBI")


def test_norm_keeps_every_script_and_folds_special_latin_letters():
    assert norm("MØ") == "mo"
    assert norm("Мумий Тролль") == "мумийтролль"
    assert norm("Straße") == "strasse"
    assert norm("Ærøskøbing") == "aeroskobing"
    assert norm("Мумий Тролль") != norm("Сплин") != ""
    assert toks("Мумий Тролль") == ["мумий", "тролль"]


def test_latin_keys_are_unchanged():
    # Caches are keyed on these: accented Latin and punctuation fold as before.
    assert norm("Beyoncé & Jay-Z") == "beyonceandjayz"
    assert norm("A$AP Rocky") == "asaprocky"
    assert l._norm("Don’t Stop — Sigur Rós") == "dont stop sigur ros"
    assert l._norm("rock–roll") == "rockroll"


def test_identical_non_latin_album_titles_pair():
    assert cm.same_album("Привет", "Привет")
    assert not cm.same_album("Привет", "Пока")
    rows = [{"title": "Пока", "year": "2020"}, {"title": "Привет", "year": "2020"}]
    assert cm.pick_album(rows, "Привет", "2020", None)["title"] == "Привет"
    album = {"id": "1", "title": "Привет", "kind": "album", "trackCount": 12, "explicit": False, "year": "2020"}
    assert cm.missing_albums([album], ["Привет"]) == []


# ---------------------------------------------------------------- collaboration splitting

def test_primary_artist_keeps_single_acts_whole():
    assert primary_artist("AC/DC") == "AC/DC"
    assert primary_artist("Years & Years") == "Years & Years"
    assert primary_artist("Lil Nas X") == "Lil Nas X"
    assert primary_artist("Kool & the Gang feat. Drake") == "Kool & the Gang"


def test_primary_artist_still_splits_collaborations():
    assert primary_artist("Drake / Future") == "Drake"
    assert primary_artist("Drake & Future") == "Drake"
    assert primary_artist("Drake x Future") == "Drake"
    assert primary_artist("Lil Nas X & Billy Ray Cyrus") == "Lil Nas X"


def test_lyrics_primary_artist_keeps_single_acts_whole():
    names = ["Lil Nas X", "Tyler, The Creator", "Simon & Garfunkel", "Of Monsters and Men"]
    assert [l._primary_artist_raw(a) for a in names] == names
    assert l._primary_artist_raw("Simon & Garfunkel feat. Drake") == "Simon & Garfunkel"
    assert l._primary_artist_raw("Drake x Future") == "Drake"
    assert l._artist_names("Lil Nas X & Billy Ray Cyrus") == {"lil nas x", "billy ray cyrus"}


def test_and_ampersand_and_plus_are_one_join_for_known_acts():
    for name in ("Simon and Garfunkel", "Mumford and Sons", "Florence and the Machine", "Years and Years"):
        assert l._primary_artist_raw(name) == name
        assert primary_artist(name) == name
    assert l._primary_artist_raw("Drake and The Weeknd") == "Drake"


# ---------------------------------------------------------------- spotify title cleaning

def test_clean_title_drops_from_movie_and_clean_version():
    assert sm.clean_title('Song - From "Movie"') == "Song"
    assert sm.clean_title('Song - From "Movie!"') == "Song"
    assert sm.clean_title("Song (Clean Version)") == "Song"
    assert sm.version_flags("Song (Clean Version)") == set()
    assert sm.version_flags("Song (Explicit Version)") == set()
    assert sm.version_flags("Song (Acoustic Version)") == {"acoustic", "alt"}


# ---------------------------------------------------------------- labels

def _labels(title: str) -> list[str]:
    return detect_labels(title, None, None, 200, False)


def test_live_needs_performance_context():
    assert _labels("Live and Let Die") == []
    assert _labels("Paul McCartney - Live and Let Die") == []
    assert _labels("Live Forever") == []
    for title in ("Song (Live)", "Song [Live at Wembley]", "Song - Live", "Song Live at MSG", "Song Live from London"):
        assert _labels(title) == ["live"], title


def test_reverb_alone_is_not_slowed():
    assert detect_labels("Reverb Park", None, "", 1, False) == []
    assert _labels("Song slowed + reverb") == ["slowed"]
    assert _labels("Song (Reverb)") == ["slowed"]
    assert _labels("Song & Reverb") == ["slowed"]
