from __future__ import annotations

import logging
import re
import stat
import time
from collections.abc import Callable
from datetime import UTC, datetime
from functools import partial
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

from hnca_stt.api_client import ApiError, LeaseLost
from hnca_stt.chapters import Chapter, ChapterError
from hnca_stt.cleanup import CleanupError, CleanupStep
from hnca_stt.cloud_openai import CloudError
from hnca_stt.merge import MergeResult
from hnca_stt.runner import (
    WORKDIR_PREFIX,
    Deps,
    process_job,
    purge_stale_workdirs,
    run_batch,
    seconds_until_next_run,
    vocabulary_terms,
)

from .fakes import (
    AUDIO_KEY,
    LEASE,
    PREFIX,
    SECRET_MARKER,
    TOKEN,
    ZOOM_KEY,
    FakeApi,
    FakeAsr,
    FakeCloud,
    FakeFfmpeg,
    FakeStore,
    default_segments,
    make_job,
)

OPENAI_KEY = f"{PREFIX}transcript.openai.vtt"
GEMINI_KEY = f"{PREFIX}transcript.gemini.vtt"
OPENAI_TEXTS = ["Xin chào, các bạn.", f"{SECRET_MARKER} nhé."]
GEMINI_TEXTS = ["Xin chào các bạn", f"{SECRET_MARKER} nhé"]
STATS_KEY = re.compile(r"^[a-z0-9_]{1,40}$")


def build(
    tmp_path: Path,
    *,
    api: FakeApi | None = None,
    store: FakeStore | None = None,
    asr: FakeAsr | None = None,
    cloud: dict | None = None,
    run: FakeFfmpeg | None = None,
    heartbeat_seconds: float = 3600.0,
    cleanup: CleanupStep | None = None,
    clock: Callable[[], float] = time.monotonic,
) -> Deps:
    api = api or FakeApi()
    return Deps(
        api=api,  # type: ignore[arg-type]
        store=store or FakeStore(api),  # type: ignore[arg-type]
        asr=asr or FakeAsr(),  # type: ignore[arg-type]
        cloud=cloud if cloud is not None else {"openai": FakeCloud(OPENAI_TEXTS)},
        vocabulary=["AI", "landing page"],
        cleanup=cleanup,
        work_dir=str(tmp_path),
        heartbeat_seconds=heartbeat_seconds,
        run=run or FakeFfmpeg(),
        clock=clock,
    )


def leftovers(tmp_path: Path) -> list[Path]:
    return sorted(tmp_path.iterdir())


# ---- một việc, đường đi đúng -----------------------------------------------------------------------------------------------


def test_done_job_writes_the_vtt_then_reports_complete_and_removes_the_work_dir(tmp_path: Path) -> None:
    api = FakeApi()
    deps = build(tmp_path, api=api)

    outcome = process_job(make_job(), deps)

    assert outcome == "done"
    assert api.events == ["upload", "complete"]
    vtt = deps.store.uploaded[OPENAI_KEY]  # type: ignore[attr-defined]
    assert vtt.startswith("WEBVTT\n\n")
    assert "<v Cô Lan>Xin chào, các bạn." in vtt
    assert f"<v Anh Nam>{SECRET_MARKER} nhé." in vtt
    job, keys, stats = api.completed[0]
    assert keys == {"openai": OPENAI_KEY}
    assert all(STATS_KEY.match(k) and isinstance(v, int | float) for k, v in stats.items())
    assert stats["chunks"] == 2 and stats["audio_seconds"] == 500 and stats["zoom_cues"] == 2 and stats["openai_words"] == 6
    assert leftovers(tmp_path) == []


def test_chunks_are_cut_from_the_wav_at_the_planned_points(tmp_path: Path) -> None:
    ffmpeg = FakeFfmpeg()
    cloud = FakeCloud(OPENAI_TEXTS)

    process_job(make_job(), build(tmp_path, run=ffmpeg, cloud={"openai": cloud}))

    cuts = [(args[args.index("-ss") + 1], args[args.index("-to") + 1]) for args in ffmpeg.cuts]
    assert cloud.calls == [0, 1]
    assert len(cuts) == 2 and cuts[0][0] == "0.000" and cuts[1][1] == "500.000" and cuts[0][1] == cuts[1][0]


def test_both_providers_produce_two_vtts_merged_separately(tmp_path: Path) -> None:
    api = FakeApi()
    openai, gemini = FakeCloud(OPENAI_TEXTS), FakeCloud(GEMINI_TEXTS)
    deps = build(tmp_path, api=api, cloud={"openai": openai, "gemini": gemini})

    assert process_job(make_job(), deps) == "done"

    uploaded = deps.store.uploaded  # type: ignore[attr-defined]
    assert set(uploaded) == {OPENAI_KEY, GEMINI_KEY}
    assert "Xin chào, các bạn." in uploaded[OPENAI_KEY] and "Xin chào, các bạn." not in uploaded[GEMINI_KEY]
    assert "Xin chào các bạn" in uploaded[GEMINI_KEY]
    assert api.completed[0][1] == {"openai": OPENAI_KEY, "gemini": GEMINI_KEY}
    assert openai.calls == gemini.calls == [0, 1]
    assert "openai_words" in api.completed[0][2] and "gemini_words" in api.completed[0][2]


def test_job_without_a_zoom_vtt_runs_with_no_speaker_names(tmp_path: Path) -> None:
    api = FakeApi()
    deps = build(tmp_path, api=api)

    assert process_job(make_job(zoom=False), deps) == "done"

    assert "<v " not in deps.store.uploaded[OPENAI_KEY]  # type: ignore[attr-defined]
    assert api.completed[0][2]["zoom_cues"] == 0


def test_a_chunk_without_speech_is_not_cut_and_not_sent_to_the_cloud(tmp_path: Path) -> None:
    first_only = default_segments()[:1]
    ffmpeg, cloud = FakeFfmpeg(), FakeCloud(OPENAI_TEXTS)

    process_job(make_job(), build(tmp_path, asr=FakeAsr(first_only), run=ffmpeg, cloud={"openai": cloud}))

    assert cloud.calls == [0] and len(ffmpeg.cuts) == 1


def test_work_dir_is_private_to_the_owner(tmp_path: Path) -> None:
    deps = build(tmp_path)

    process_job(make_job(), deps)

    mode = stat.S_IMODE(deps.store.download_dirs[0].stat().st_mode) if deps.store.download_dirs[0].exists() else None  # type: ignore[attr-defined]
    assert mode is None  # đã xoá
    assert deps.store.download_dirs[0].name.startswith(WORKDIR_PREFIX)  # type: ignore[attr-defined]


def test_work_dir_created_by_the_job_has_mode_0700(tmp_path: Path) -> None:
    modes: list[int] = []

    class Peek(FakeStore):
        def download(self, key: str, target: Path) -> None:
            modes.append(stat.S_IMODE(target.parent.stat().st_mode))
            super().download(key, target)

    api = FakeApi()
    process_job(make_job(), build(tmp_path, api=api, store=Peek(api)))

    assert modes and set(modes) == {0o700}


# ---- lỗi: không VTT, báo fail, thư mục tạm vẫn bị xoá ----------------------------------------------------------------------


def test_a_chunk_that_cannot_be_transcribed_fails_the_job_with_no_vtt_at_all(tmp_path: Path) -> None:
    api = FakeApi()
    broken = FakeCloud(OPENAI_TEXTS, fail_chunk=1, error=CloudError("openai_http_503"))
    deps = build(tmp_path, api=api, cloud={"openai": broken})

    assert process_job(make_job(), deps) == "failed"

    assert deps.store.uploaded == {}  # type: ignore[attr-defined]
    assert api.completed == [] and [code for _, code in api.failed] == ["openai_http_503"]
    assert leftovers(tmp_path) == []


def test_when_one_of_two_providers_breaks_no_vtt_is_written_for_either(tmp_path: Path) -> None:
    api = FakeApi()
    cloud = {
        "openai": FakeCloud(OPENAI_TEXTS),
        "gemini": FakeCloud(GEMINI_TEXTS, fail_chunk=0, error=CloudError("gemini_http_500")),
    }
    deps = build(tmp_path, api=api, cloud=cloud)

    assert process_job(make_job(), deps) == "failed"

    assert deps.store.uploaded == {} and api.completed == []  # type: ignore[attr-defined]
    assert [code for _, code in api.failed] == ["gemini_http_500"]
    assert leftovers(tmp_path) == []


def test_a_gemini_file_that_cannot_be_deleted_fails_the_job_with_an_enum_code_and_no_vtt(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    import httpx

    from hnca_stt.cloud_gemini import GeminiTranscriber

    def server(request: httpx.Request) -> httpx.Response:
        if request.method == "POST" and request.url.path == "/upload/v1beta/files":
            return httpx.Response(200, headers={"x-goog-upload-url": "https://upload.example.test/s"})
        if request.url.host == "upload.example.test":
            return httpx.Response(200, json={"file": {"name": "files/x1", "uri": "https://f.example.test/x1", "state": "ACTIVE"}})
        if request.method == "POST":
            body = {"steps": [{"type": "model_output", "content": [{"type": "text", "text": f"{SECRET_MARKER} nhé"}]}]}
            return httpx.Response(200, json=body)
        return httpx.Response(403)

    gemini = GeminiTranscriber(
        "k" * 24,
        "m",
        [],
        client=httpx.Client(transport=httpx.MockTransport(server)),
        sleep=lambda _s: None,
        base_url="https://gemini.example.test",
    )
    api = FakeApi()
    deps = build(tmp_path, api=api, cloud={"gemini": gemini.transcribe})

    with caplog.at_level(logging.DEBUG):
        assert process_job(make_job(), deps) == "failed"

    assert [code for _, code in api.failed] == ["gemini_delete_failed"]
    assert deps.store.uploaded == {} and api.completed == []  # type: ignore[attr-defined]
    assert leftovers(tmp_path) == []
    assert SECRET_MARKER not in "\n".join(r.getMessage() for r in caplog.records if r.name.startswith("hnca_stt"))


@pytest.mark.parametrize(
    ("kind", "expected"),
    [
        ("asr", "asr_error"),
        ("internal", "internal_error"),
        ("ffmpeg", "ffmpeg_failed"),
        ("audio_missing", "r2_download_failed"),
        ("zoom_missing", "r2_download_failed"),
    ],
)
def test_failures_are_reported_with_short_codes_and_the_temp_dir_is_still_removed(
    tmp_path: Path, kind: str, expected: str
) -> None:
    from hnca_stt.asr import AsrError

    api = FakeApi()
    store = FakeStore(api)
    asr = FakeAsr()
    run = FakeFfmpeg()
    if kind == "asr":
        asr = FakeAsr(error=AsrError())
    elif kind == "internal":
        asr = FakeAsr(error=ValueError(f"chi tiết có {SECRET_MARKER}"))
    elif kind == "ffmpeg":
        run = FakeFfmpeg(fail=True)
    elif kind == "audio_missing":
        del store.objects[AUDIO_KEY]
    else:
        del store.objects[ZOOM_KEY]

    outcome = process_job(make_job(), build(tmp_path, api=api, store=store, asr=asr, run=run))

    assert outcome == "failed"
    assert [code for _, code in api.failed] == [expected]
    assert store.uploaded == {} and api.completed == []
    assert leftovers(tmp_path) == []


def test_upload_failure_after_a_good_transcription_fails_the_job(tmp_path: Path) -> None:
    from hnca_stt.r2 import R2Error

    class BrokenUpload(FakeStore):
        def upload_vtt(self, key: str, text: str) -> None:
            raise R2Error("r2_upload_failed")

    api = FakeApi()
    assert process_job(make_job(), build(tmp_path, api=api, store=BrokenUpload(api))) == "failed"
    assert [code for _, code in api.failed] == ["r2_upload_failed"] and leftovers(tmp_path) == []


# ---- mất quyền giữ việc ----------------------------------------------------------------------------------------------------


def test_heartbeats_are_sent_while_the_job_runs(tmp_path: Path) -> None:
    import threading

    api = FakeApi()
    gate = threading.Event()
    deps = build(tmp_path, api=api, asr=FakeAsr(wait_for=gate), heartbeat_seconds=0.01)
    timer = threading.Timer(0.3, gate.set)
    timer.start()

    assert process_job(make_job(), deps) == "done"
    timer.cancel()

    assert api.heartbeats >= 2


def test_lease_lost_on_heartbeat_abandons_the_job_without_complete_fail_or_vtt(tmp_path: Path) -> None:
    api = FakeApi()
    api.heartbeat_error = LeaseLost()
    deps = build(tmp_path, api=api, asr=FakeAsr(wait_for=api.heartbeat_seen), heartbeat_seconds=0.01)

    assert process_job(make_job(), deps) == "lost"

    assert api.completed == [] and api.failed == [] and deps.store.uploaded == {}  # type: ignore[attr-defined]
    assert leftovers(tmp_path) == []


def test_lease_lost_on_complete_is_not_a_failure(tmp_path: Path) -> None:
    api = FakeApi()
    api.complete_error = LeaseLost()

    assert process_job(make_job(), build(tmp_path, api=api)) == "lost"
    assert api.failed == [] and leftovers(tmp_path) == []


def test_api_unreachable_when_completing_tries_to_fail_and_gives_up_quietly(tmp_path: Path) -> None:
    api = FakeApi()
    api.complete_error = ApiError("api_network")
    api.fail_error = ApiError("api_network")

    assert process_job(make_job(), build(tmp_path, api=api)) == "failed"
    assert api.events == ["upload", "complete", "fail"] and leftovers(tmp_path) == []


# ---- nhịp: nhiều việc, lỗi API, việc lặp -----------------------------------------------------------------------------------


def test_run_batch_claims_until_204_counts_outcomes_and_unloads_the_model(tmp_path: Path) -> None:
    api = FakeApi([make_job("1"), make_job("2"), make_job("3")])
    api.heartbeat_error = None
    broken = FakeCloud(OPENAI_TEXTS, fail_chunk=0, error=CloudError("openai_http_500"))
    asr = FakeAsr()
    deps = build(tmp_path, api=api, asr=asr, cloud={"openai": broken})

    result = run_batch(deps)

    assert (result.done, result.failed, result.lost, result.api_error) == (0, 3, 0, False)
    assert [job.job_id for job, _ in api.failed] == ["1", "2", "3"]
    assert asr.unloaded == 1 and not result.healthy


def test_run_batch_mixed_outcomes(tmp_path: Path) -> None:
    api = FakeApi([make_job("1"), make_job("2")])
    deps = build(tmp_path, api=api)

    result = run_batch(deps)

    assert (result.done, result.failed, result.healthy) == (2, 0, True)
    assert [job.job_id for job, _, _ in api.completed] == ["1", "2"]


def test_complete_rejected_because_the_vtt_is_not_on_storage_is_a_failed_job_not_a_lost_one(tmp_path: Path) -> None:
    api = FakeApi([make_job("1")])
    api.complete_error = ApiError("stt_output_not_on_storage")
    deps = build(tmp_path, api=api)

    result = run_batch(deps)

    assert (result.done, result.failed, result.lost, result.healthy) == (0, 1, 0, False)
    assert [code for _, code in api.failed] == ["stt_output_not_on_storage"]
    assert leftovers(tmp_path) == []


def test_complete_answered_lease_lost_is_a_lost_job_and_the_batch_stays_healthy(tmp_path: Path) -> None:
    api = FakeApi([make_job("1")])
    api.complete_error = LeaseLost()

    result = run_batch(build(tmp_path, api=api))

    assert (result.done, result.failed, result.lost, result.healthy) == (0, 0, 1, True)
    assert api.failed == []


def test_run_batch_stops_when_the_api_cannot_be_reached(tmp_path: Path) -> None:
    api = FakeApi([make_job("1"), ApiError("api_http_503"), make_job("3")])

    result = run_batch(build(tmp_path, api=api))

    assert (result.done, result.api_error, result.healthy) == (1, True, False)
    assert [job.job_id for job, _, _ in api.completed] == ["1"]


def test_run_batch_stops_when_the_same_job_is_handed_out_twice(tmp_path: Path) -> None:
    api = FakeApi([make_job("1"), make_job("1"), make_job("2")])

    result = run_batch(build(tmp_path, api=api))

    assert result.done == 1 and len(api.completed) == 1


# ---- bước dọn chữ ------------------------------------------------------------------------------------------------------------

RAW_OPENAI_KEY = f"{PREFIX}transcript.openai.raw.vtt"
RAW_GEMINI_KEY = f"{PREFIX}transcript.gemini.raw.vtt"


def exclaim(batch: list[dict], _vocab: list[str]) -> list[dict]:
    return [{"i": item["i"], "text": item["text"].rstrip(".") + "!"} for item in batch]


def cleaning() -> CleanupStep:
    return CleanupStep("gemini", exclaim)


def failing_with(error: Exception) -> CleanupStep:
    def rewrite(_batch: list[dict], _vocab: list[str]) -> list[dict]:
        raise error

    return CleanupStep("gemini", rewrite)


def test_cleanup_off_changes_nothing_no_raw_file_and_no_cleanup_stats(tmp_path: Path) -> None:
    api = FakeApi()
    deps = build(tmp_path, api=api)

    assert process_job(make_job(), deps) == "done"

    assert set(deps.store.uploaded) == {OPENAI_KEY}  # type: ignore[attr-defined]
    assert not [key for key in api.completed[0][2] if key.startswith("cleanup_")]


def test_cleanup_on_stores_the_raw_and_the_cleaned_vtt_and_reports_only_the_api_key(tmp_path: Path) -> None:
    baseline = build(tmp_path)
    process_job(make_job(), baseline)
    api = FakeApi()
    deps = build(tmp_path, api=api, cleanup=cleaning())

    assert process_job(make_job(), deps) == "done"

    uploaded = deps.store.uploaded  # type: ignore[attr-defined]
    assert set(uploaded) == {RAW_OPENAI_KEY, OPENAI_KEY}
    assert uploaded[RAW_OPENAI_KEY] == baseline.store.uploaded[OPENAI_KEY]  # type: ignore[attr-defined]
    assert "<v Cô Lan>Xin chào, các bạn!" in uploaded[OPENAI_KEY] and "Xin chào, các bạn!" not in uploaded[RAW_OPENAI_KEY]
    assert f"<v Anh Nam>{SECRET_MARKER} nhé!" in uploaded[OPENAI_KEY]
    _job, keys, stats = api.completed[0]
    assert keys == {"openai": OPENAI_KEY}
    assert all(key == f"{PREFIX}transcript.{provider}.vtt" for provider, key in keys.items())
    assert (stats["cleanup_cues_total"], stats["cleanup_cues_changed"], stats["cleanup_batches_failed"]) == (2, 2, 0)
    assert all(STATS_KEY.match(k) and isinstance(v, int | float) for k, v in stats.items())
    assert len(stats) <= 50


def test_cleanup_runs_for_each_transcription_provider_and_sums_the_counts(tmp_path: Path) -> None:
    api = FakeApi()
    deps = build(
        tmp_path, api=api, cloud={"openai": FakeCloud(OPENAI_TEXTS), "gemini": FakeCloud(GEMINI_TEXTS)}, cleanup=cleaning()
    )

    assert process_job(make_job(), deps) == "done"

    assert set(deps.store.uploaded) == {RAW_OPENAI_KEY, OPENAI_KEY, RAW_GEMINI_KEY, GEMINI_KEY}  # type: ignore[attr-defined]
    assert api.completed[0][1] == {"openai": OPENAI_KEY, "gemini": GEMINI_KEY}
    assert api.completed[0][2]["cleanup_cues_total"] == 4


@pytest.mark.parametrize(
    "error",
    [CleanupError("cleanup_gemini_timeout"), RuntimeError(f"lỗi bất ngờ có {SECRET_MARKER}")],
)
def test_a_cleanup_failure_still_completes_the_job_with_the_raw_text(tmp_path: Path, error: Exception) -> None:
    baseline = build(tmp_path)
    process_job(make_job(), baseline)
    api = FakeApi()
    deps = build(tmp_path, api=api, cleanup=failing_with(error))

    assert process_job(make_job(), deps) == "done"

    uploaded = deps.store.uploaded  # type: ignore[attr-defined]
    assert api.failed == [] and len(api.completed) == 1
    assert uploaded[OPENAI_KEY] == uploaded[RAW_OPENAI_KEY] == baseline.store.uploaded[OPENAI_KEY]  # type: ignore[attr-defined]
    stats = api.completed[0][2]
    code = "cleanup_gemini_timeout" if isinstance(error, CleanupError) else "cleanup_gemini_error"
    assert stats["cleanup_batches_failed"] == 1 and stats[code] == 1 and stats["cleanup_cues_changed"] == 0
    assert leftovers(tmp_path) == []


def test_a_lease_lost_while_cleaning_stops_before_anything_is_uploaded(tmp_path: Path) -> None:
    import time

    api = FakeApi()
    api.heartbeat_error = LeaseLost()

    def slow(batch: list[dict], vocab: list[str]) -> list[dict]:
        api.heartbeat_seen.wait(timeout=5)
        time.sleep(0.2)
        return exclaim(batch, vocab)

    deps = build(tmp_path, api=api, heartbeat_seconds=0.01, cleanup=CleanupStep("gemini", slow))

    assert process_job(make_job(), deps) == "lost"

    assert deps.store.uploaded == {} and api.completed == []  # type: ignore[attr-defined]


def test_a_raw_vtt_that_cannot_be_stored_fails_the_job_before_complete(tmp_path: Path) -> None:
    from hnca_stt.r2 import R2Error

    class RawRejectingStore(FakeStore):
        def upload_vtt(self, key: str, text: str) -> None:
            if key.endswith(".raw.vtt"):
                raise R2Error("r2_upload_failed")
            super().upload_vtt(key, text)

    api = FakeApi()
    deps = build(tmp_path, api=api, store=RawRejectingStore(api), cleanup=cleaning())

    assert process_job(make_job(), deps) == "failed"

    assert [code for _, code in api.failed] == ["r2_upload_failed"] and api.completed == []


def test_the_complete_payload_stays_within_the_api_key_cap_in_the_worst_case(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Hai bên chép chữ, mỗi bên đủ 8 khoá merge, mọi lô dọn lỗi với mã HTTP khác nhau."""
    from hnca_stt import runner as runner_module
    from hnca_stt.cleanup import cleanup_cues
    from hnca_stt.vtt import OutCue

    merge_keys = ["equal", "cloud", "pho", "cloud_ins", "pho_only_drop", "pho_only_keep", "words", "cues"]
    cues = [OutCue(float(n), n + 0.5, "Cô Lan", f"đây là câu số {n} chưa chuẩn lắm") for n in range(300)]
    monkeypatch.setattr(
        runner_module, "merge_transcript", lambda *_a, **_k: MergeResult(cues=cues, words=[], stats=dict.fromkeys(merge_keys, 1))
    )
    monkeypatch.setattr(runner_module, "cleanup_cues", partial(cleanup_cues, batch_size=1))
    calls = [0]

    def fails_differently(_batch: list[dict], _vocab: list[str]) -> list[dict]:
        calls[0] += 1
        raise CleanupError(f"cleanup_gemini_http_{100 + calls[0] % 900}")

    api = FakeApi()
    deps = build(
        tmp_path,
        api=api,
        cloud={"openai": FakeCloud(OPENAI_TEXTS), "gemini": FakeCloud(GEMINI_TEXTS)},
        cleanup=CleanupStep("gemini", fails_differently),
    )

    assert process_job(make_job(), deps) == "done"

    stats = api.completed[0][2]
    assert calls[0] == 600 and stats["cleanup_batches_failed"] == 600
    assert len(stats) <= 50, sorted(stats)
    assert all(STATS_KEY.match(k) for k in stats)


def test_the_cleanup_time_budget_is_shared_by_the_whole_job_not_reset_per_transcription_provider(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Hai bên chép chữ, mỗi lô dọn tốn 600 s: trần thật (3600 s) cho cả việc chỉ đủ 6 lô, không phải 6 lô mỗi bên."""
    from hnca_stt import runner as runner_module
    from hnca_stt.cleanup import cleanup_cues
    from hnca_stt.vtt import OutCue

    cues = [OutCue(float(n), n + 0.5, "Cô Lan", f"đây là câu số {n} chưa chuẩn lắm") for n in range(30)]
    monkeypatch.setattr(
        runner_module, "merge_transcript", lambda *_a, **_k: MergeResult(cues=cues, words=[], stats={"words": 1, "cues": 30})
    )
    monkeypatch.setattr(runner_module, "cleanup_cues", partial(cleanup_cues, batch_size=1))
    now = [1000.0]
    calls = [0]

    def slow(batch: list[dict], vocab: list[str]) -> list[dict]:
        calls[0] += 1
        now[0] += 600.0
        return exclaim(batch, vocab)

    api = FakeApi()
    deps = build(
        tmp_path,
        api=api,
        cloud={"openai": FakeCloud(OPENAI_TEXTS), "gemini": FakeCloud(GEMINI_TEXTS)},
        cleanup=CleanupStep("gemini", slow),
        clock=lambda: now[0],
    )

    assert process_job(make_job(), deps) == "done"

    stats = api.completed[0][2]
    assert calls[0] == 6
    assert stats["cleanup_cues_changed"] == 6 and stats["cleanup_gemini_budget"] == 54 and stats["cleanup_batches_failed"] == 54


# ---- riêng tư: log không mang chữ, token, khoá hay mã giữ việc --------------------------------------------------------------


def test_logs_never_carry_transcribed_text_tokens_keys_or_lease_tokens(tmp_path: Path, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    api = FakeApi([make_job("1"), make_job("2")])
    ok = build(tmp_path, api=api, cloud={"openai": FakeCloud(OPENAI_TEXTS)})
    run_batch(ok)
    api2 = FakeApi([make_job("3")])
    api2.fail_error = ApiError("api_network")
    run_batch(build(tmp_path, api=api2, asr=FakeAsr(error=ValueError(f"lỗi có {SECRET_MARKER} và {TOKEN}"))))
    api3 = FakeApi([make_job("4")])
    api3.heartbeat_error = LeaseLost()
    run_batch(build(tmp_path, api=api3, asr=FakeAsr(wait_for=api3.heartbeat_seen), heartbeat_seconds=0.01))

    def explodes(_batch: list[dict], _vocab: list[str]) -> list[dict]:
        raise RuntimeError(f"lỗi có {SECRET_MARKER} và {TOKEN}")

    def oversized(batch: list[dict], _vocab: list[str]) -> list[dict]:
        return [{"i": item["i"], "text": f"{SECRET_MARKER} xin chào " * 20} for item in batch]

    for job_id, rewrite in (("5", explodes), ("6", oversized)):
        run_batch(build(tmp_path, api=FakeApi([make_job(job_id)]), cleanup=CleanupStep("gemini", rewrite)))

    logs = caplog.text
    assert "job done id=1" in logs and "job failed id=3 code=internal_error type=ValueError" in logs and "job lost id=4" in logs
    assert logs.count("cleanup batch failed") == 2 and "job done id=5" in logs and "job done id=6" in logs
    for secret in (SECRET_MARKER, "xin chào", TOKEN, LEASE, AUDIO_KEY, ZOOM_KEY, PREFIX, "zoom-recordings", str(tmp_path)):
        assert secret not in logs, secret


# ---- dọn dẹp và lịch ---------------------------------------------------------------------------------------------------------


def test_purge_stale_workdirs_removes_only_directories_of_this_service(tmp_path: Path) -> None:
    (tmp_path / f"{WORKDIR_PREFIX}abc").mkdir()
    (tmp_path / f"{WORKDIR_PREFIX}abc" / "audio.wav").write_bytes(b"x")
    (tmp_path / f"{WORKDIR_PREFIX}def").mkdir()
    (tmp_path / "keep-me").mkdir()
    (tmp_path / f"{WORKDIR_PREFIX}file").write_bytes(b"x")

    assert purge_stale_workdirs(str(tmp_path)) == 2
    assert sorted(p.name for p in tmp_path.iterdir()) == sorted(["keep-me", f"{WORKDIR_PREFIX}file"])


VN = ZoneInfo("Asia/Ho_Chi_Minh")


@pytest.mark.parametrize(
    ("now_utc", "expected"),
    [
        (datetime(2026, 10, 17, 17, 0, tzinfo=UTC), 3600.0),  # 00:00 giờ VN ⇒ còn 1 giờ
        (datetime(2026, 10, 17, 18, 0, tzinfo=UTC), 86400.0),  # đúng 01:00 giờ VN ⇒ lần sau là ngày mai
        (datetime(2026, 10, 17, 18, 0, 1, tzinfo=UTC), 86399.0),
        (datetime(2026, 10, 17, 3, 0, tzinfo=UTC), 15 * 3600.0),  # 10:00 VN ⇒ 15 giờ nữa
        (datetime(2026, 10, 17, 16, 59, 59, tzinfo=UTC), 3601.0),
    ],
)
def test_seconds_until_next_run_uses_the_vietnam_clock(now_utc: datetime, expected: float) -> None:
    assert seconds_until_next_run(now_utc, 1, VN) == expected


def test_vocabulary_terms_keeps_single_words_lowercased() -> None:
    assert vocabulary_terms(["AI", "landing page", "Zalo"]) == frozenset({"ai", "zalo"})


# ---- gợi ý chương cho video ----------------------------------------------------------------------------------------------------


class FakeSuggester:
    def __init__(self, chapters: list[Chapter] | Exception) -> None:
        self.chapters = chapters
        self.calls: list[tuple[list, float]] = []

    def __call__(self, cues: list, duration: float) -> list[Chapter]:
        self.calls.append((cues, duration))
        if isinstance(self.chapters, Exception):
            raise self.chapters
        return self.chapters


CHAPTERS = [Chapter(0, "Mở đầu"), Chapter(300, "Phần hai")]


def with_chapters(tmp_path: Path, suggester: FakeSuggester | None, api: FakeApi | None = None) -> Deps:
    deps = build(tmp_path, api=api)
    deps.chapters = suggester
    return deps


def test_a_video_job_submits_chapters_after_the_vtt_and_before_complete(tmp_path: Path) -> None:
    api = FakeApi()
    suggester = FakeSuggester(CHAPTERS)

    outcome = process_job(make_job(bai_viet_id="42"), with_chapters(tmp_path, suggester, api))

    assert outcome == "done"
    assert api.events == ["upload", "chapters", "complete"]
    assert api.chapters_posted[0][1] == [(0, "Mở đầu"), (300, "Phần hai")]
    cues, duration = suggester.calls[0]
    assert duration == 500.0 and any(SECRET_MARKER in c.text for c in cues)
    stats = api.completed[0][2]
    assert stats["chapters_suggested"] == 2 and "chapters_failed" not in stats
    assert all(STATS_KEY.match(k) for k in stats)


def test_a_session_job_never_asks_for_chapters(tmp_path: Path) -> None:
    api = FakeApi()
    suggester = FakeSuggester(CHAPTERS)

    assert process_job(make_job(), with_chapters(tmp_path, suggester, api)) == "done"

    assert suggester.calls == [] and api.chapters_posted == [] and "chapters" not in api.events
    assert "chapters_suggested" not in api.completed[0][2]


def test_chapters_off_means_a_video_job_runs_as_before(tmp_path: Path) -> None:
    api = FakeApi()

    assert process_job(make_job(bai_viet_id="42"), with_chapters(tmp_path, None, api)) == "done"

    assert api.events == ["upload", "complete"]


def test_no_chapters_suggested_posts_nothing_but_the_job_is_done(tmp_path: Path) -> None:
    api = FakeApi()

    assert process_job(make_job(bai_viet_id="42"), with_chapters(tmp_path, FakeSuggester([]), api)) == "done"

    assert api.events == ["upload", "complete"] and api.completed[0][2]["chapters_suggested"] == 0


@pytest.mark.parametrize("error", [ChapterError("chapters_gemini_http_429"), ApiError("api_http_422")])
def test_a_chapters_failure_does_not_fail_the_transcript(
    tmp_path: Path, error: Exception, caplog: pytest.LogCaptureFixture
) -> None:
    api = FakeApi()
    if isinstance(error, ApiError):
        api.chapters_error = error
        suggester = FakeSuggester(CHAPTERS)
    else:
        suggester = FakeSuggester(error)
    caplog.set_level(logging.WARNING)

    outcome = process_job(make_job(bai_viet_id="42"), with_chapters(tmp_path, suggester, api))

    assert outcome == "done"
    assert api.failed == [] and "complete" in api.events
    stats = api.completed[0][2]
    assert stats["chapters_failed"] == 1 and "chapters_suggested" not in stats
    assert "chapters skipped" in caplog.text and error.code in caplog.text
    assert "Mở đầu" not in caplog.text and SECRET_MARKER not in caplog.text


def test_losing_the_lease_while_submitting_chapters_loses_the_job_without_complete(tmp_path: Path) -> None:
    api = FakeApi()
    api.chapters_error = LeaseLost()

    outcome = process_job(make_job(bai_viet_id="42"), with_chapters(tmp_path, FakeSuggester(CHAPTERS), api))

    assert outcome == "lost"
    assert "complete" not in api.events and api.failed == []
