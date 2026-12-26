"""yt-dlp self-update: throttle / lock decisions and the update run, with pip mocked out."""
import asyncio
import dataclasses

import pytest

from app import stream, youtube_service, ytdlp_updater


def run(coro):
    return asyncio.run(coro)


@pytest.fixture
def updater(monkeypatch):
    """Fresh module state, auto-update on, and a fake update that records its calls."""
    calls: list[str] = []
    result = {"ok": True, "before": "2026.10.26", "after": "2026.12.12", "changed": True, "output": ""}

    async def fake_update():
        calls.append("update")
        await asyncio.sleep(0.05)
        return dict(result)

    async def fake_forget():
        calls.append("forget")

    monkeypatch.setattr(ytdlp_updater, "_lock", asyncio.Lock())
    monkeypatch.setattr(ytdlp_updater, "_last_attempt", None)
    monkeypatch.setattr(ytdlp_updater, "_trigger_task", None)
    monkeypatch.setattr(ytdlp_updater, "settings", dataclasses.replace(ytdlp_updater.settings, ytdlp_auto_update=True))
    monkeypatch.setattr(youtube_service, "update_ytdlp", fake_update)
    monkeypatch.setattr(stream, "forget_resolved", fake_forget)
    return calls, result


def test_should_trigger_rules():
    cooldown = ytdlp_updater.TRIGGER_COOLDOWN
    assert ytdlp_updater.should_trigger(1000.0, None, busy=False)
    assert not ytdlp_updater.should_trigger(1000.0, None, busy=False, enabled=False)
    assert not ytdlp_updater.should_trigger(1000.0, None, busy=True)
    assert not ytdlp_updater.should_trigger(1000.0, 1000.0 - cooldown + 1, busy=False)
    assert ytdlp_updater.should_trigger(1000.0, 1000.0 - cooldown, busy=False)


def test_tests_never_run_pip():
    assert ytdlp_updater.settings.ytdlp_auto_update is False


def test_failures_start_one_update_per_cooldown(updater):
    calls, _ = updater

    async def go():
        started = [ytdlp_updater.request_update("test") for _ in range(5)]
        await ytdlp_updater._trigger_task
        started.append(ytdlp_updater.request_update("test again"))  # still inside the hour
        return started

    assert run(go()) == [True, False, False, False, False, False]
    assert calls == ["update", "forget"]


def test_trigger_after_cooldown_runs_again(updater, monkeypatch):
    calls, _ = updater

    async def go():
        assert ytdlp_updater.request_update("first")
        await ytdlp_updater._trigger_task
        monkeypatch.setattr(ytdlp_updater, "_last_attempt", ytdlp_updater._last_attempt - ytdlp_updater.TRIGGER_COOLDOWN)
        assert ytdlp_updater.request_update("second")
        await ytdlp_updater._trigger_task

    run(go())
    assert calls.count("update") == 2


def test_disabled_never_triggers(updater, monkeypatch):
    calls, _ = updater
    monkeypatch.setattr(ytdlp_updater, "settings", dataclasses.replace(ytdlp_updater.settings, ytdlp_auto_update=False))

    async def go():
        return ytdlp_updater.request_update("test")

    assert run(go()) is False
    assert calls == []


def test_scheduled_and_triggered_never_overlap(updater):
    calls, _ = updater

    async def go():
        scheduled = asyncio.create_task(ytdlp_updater.run_update("scheduled"))
        await asyncio.sleep(0)  # the scheduled run holds the lock now
        assert ytdlp_updater.request_update("failure") is False  # busy: skipped, not queued
        assert await ytdlp_updater.run_update("other") is None
        return await scheduled

    result = run(go())
    assert result is not None and result["after"] == "2026.12.12"
    assert calls == ["update", "forget"]


def test_unchanged_version_keeps_stream_urls(updater):
    calls, result = updater
    result.update(after=result["before"], changed=False)
    run(ytdlp_updater.run_update("scheduled"))
    assert calls == ["update"]


def test_failed_update_is_contained(updater, monkeypatch):
    async def boom():
        raise RuntimeError("pip exploded")

    monkeypatch.setattr(youtube_service, "update_ytdlp", boom)
    assert run(ytdlp_updater.run_update("scheduled")) is None
    assert not ytdlp_updater._lock.locked()


@pytest.mark.parametrize(
    ("error", "expected"),
    [
        (youtube_service.ExtractionError("Stream resolve failed", "HTTP Error 403: Forbidden"), 1),
        (youtube_service.AgeRestrictedError("Sign in to confirm your age"), 0),
        (youtube_service.SlotsFullError("YouTube busy"), 0),
    ],
)
def test_stale_looking_resolve_failure_requests_update(monkeypatch, error, expected):
    requested: list[str] = []

    async def fail(_video_id):
        raise error

    monkeypatch.setattr(youtube_service, "resolve_stream", fail)
    monkeypatch.setattr(ytdlp_updater, "request_update", lambda reason: requested.append(reason) or True)
    with pytest.raises(youtube_service.ExtractionError):
        run(stream._resolve_and_cache("dQw4w9WgXcQ"))
    assert len(requested) == expected
