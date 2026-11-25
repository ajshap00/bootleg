from ytmusicapi.exceptions import YTMusicServerError, YTMusicUserError

from app import youtube_service as yt


def _wrapped(cause: BaseException) -> yt.ExtractionError:
    err = yt.ExtractionError("lookup failed", cause)
    err.__cause__ = cause
    return err


def test_unknown_ids_are_not_found():
    assert yt.is_not_found(_wrapped(YTMusicUserError("bad id")))
    assert yt.is_not_found(_wrapped(YTMusicServerError("Server returned HTTP 400: Bad Request.\nRequest contains an invalid argument.")))
    assert yt.is_not_found(_wrapped(KeyError("Unable to find 'contents' using path ['contents', 'x'] on {}")))


def test_upstream_failures_stay_errors():
    assert not yt.is_not_found(_wrapped(YTMusicServerError("Server returned HTTP 503")))
    # An outdated client context is an upstream fault, not an unknown id.
    assert not yt.is_not_found(_wrapped(YTMusicServerError("Server returned HTTP 400: Bad Request.\nPrecondition check failed.")))
    assert not yt.is_not_found(_wrapped(TimeoutError("timed out")))
