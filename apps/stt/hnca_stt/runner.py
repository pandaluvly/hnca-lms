"""Nhịp chạy và pipeline một việc: tải M4A → WAV → PhoWhisper → khúc → đám mây → ghép → (dọn chữ) → VTT lên R2 → báo xong.

Mọi thứ phụ thuộc máy nằm ở `Config`; mọi thành phần bên ngoài (API, R2, model, đám mây, ffmpeg) được tiêm qua `Deps` để
test chạy không mạng, không model thật. Không log chữ chuyển được, token, khoá R2 hay URL: chỉ id việc, mã enum và số đếm.
"""

from __future__ import annotations

import logging
import shutil
import subprocess
import tempfile
import threading
import time
from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

from . import audio
from .api_client import ApiClient, ApiError, Job, LeaseLost
from .asr import AsrError, Transcriber
from .audio import AudioError
from .chapters import ChapterError, ChapterSuggester
from .chunking import plan_chunks
from .cleanup import BUDGET_SECONDS, CleanupStep, cleanup_cues
from .cloud_openai import CloudError
from .healthz import HealthState
from .merge import Word, merge_transcript, words_in_chunk
from .observability import capture_cleanup_incomplete, capture_job_error
from .r2 import R2Error, R2Store
from .vtt import OutCue, ZoomCue, parse_zoom_vtt, render_vtt

log = logging.getLogger(__name__)

HEARTBEAT_SECONDS = 300.0
WORKDIR_PREFIX = "hnca-stt-"
SLEEP_STEP_SECONDS = 60.0

CloudTranscribe = Callable[[Path], str]


@dataclass(slots=True)
class Deps:
    """Các thành phần một lượt chạy cần. `cloud`: bên đám mây đã bật → hàm chuyển chữ một khúc mp3.
    `cleanup`: bước dọn chữ, `None` = tắt."""

    api: ApiClient
    store: R2Store
    asr: Transcriber
    cloud: dict[str, CloudTranscribe]
    vocabulary: list[str]
    cleanup: CleanupStep | None = None
    chapters: ChapterSuggester | None = None
    work_dir: str | None = None
    heartbeat_seconds: float = HEARTBEAT_SECONDS
    run: audio.Runner | None = None
    clock: Callable[[], float] = time.monotonic


@dataclass(slots=True)
class BatchResult:
    done: int = 0
    failed: int = 0
    lost: int = 0
    api_error: bool = False

    @property
    def healthy(self) -> bool:
        return self.failed == 0 and not self.api_error


class _LeaseLostError(Exception):
    """Heartbeat báo việc đã đổi tay; pipeline dừng, không báo `fail` hay `complete`."""


class _Heartbeat:
    """Gia hạn lease mỗi `interval` giây trong lúc pipeline chạy. Gặp 409 thì đặt cờ `lost` và dừng."""

    def __init__(self, api: ApiClient, job: Job, interval: float) -> None:
        self._api = api
        self._job = job
        self._interval = interval
        self._stop = threading.Event()
        self.lost = threading.Event()
        self._thread = threading.Thread(target=self._run, daemon=True, name="stt-heartbeat")

    def start(self) -> None:
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        self._thread.join(timeout=5)

    def check(self) -> None:
        if self.lost.is_set():
            raise _LeaseLostError

    def _run(self) -> None:
        while not self._stop.wait(self._interval):
            try:
                self._api.heartbeat(self._job)
            except LeaseLost:
                self.lost.set()
                return
            except ApiError as error:
                log.warning("heartbeat failed code=%s", error.code)


def vocabulary_terms(vocabulary: list[str]) -> frozenset[str]:
    """Các từ đơn lẻ trong từ điển (chữ thường), để `merge` coi là thuật ngữ."""
    return frozenset(term.lower() for term in vocabulary if " " not in term)


def _flatten(segments: list) -> list[Word]:
    return [w for segment in segments for w in segment.words]


def _transcribe(
    job: Job, workdir: Path, deps: Deps, beat: _Heartbeat
) -> tuple[dict[str, str], dict[str, str], dict[str, int], dict[str, list[OutCue]]]:
    """Từ M4A (hoặc MP4) đến văn bản VTT của từng bên đám mây. Chưa ghi gì lên R2: khúc hỏng thì không có VTT nào.

    Trả `(rendered, raw, stats, cues)`: `rendered` là bản sẽ báo cho API; `raw` là bản trước khi dọn chữ, chỉ có khi bước dọn bật;
    `cues` là cue đã dọn của từng bên (đầu vào gợi ý chương)."""
    runner = deps.run or subprocess.run
    # Tên trung tính: nguồn là M4A (buổi học, hoặc video có M4A) hoặc MP4 (video không có M4A); ffmpeg đoán theo nội dung.
    audio_path = workdir / "audio.src"
    deps.store.download(job.audio_r2_key, audio_path)
    zoom_cues: list[ZoomCue] = []
    if job.zoom_vtt_r2_key:
        zoom_path = workdir / "zoom.vtt"
        deps.store.download(job.zoom_vtt_r2_key, zoom_path)
        zoom_cues = parse_zoom_vtt(zoom_path.read_text(encoding="utf-8", errors="replace"))
    beat.check()

    wav = workdir / "audio.wav"
    audio.convert_to_wav(audio_path, wav, runner)
    audio_path.unlink()
    duration = audio.wav_duration(wav)
    beat.check()

    segments = deps.asr.transcribe(wav)
    pho_words = _flatten(segments)
    chunks = plan_chunks(segments, duration)
    beat.check()

    texts: dict[str, list[str]] = {provider: [] for provider in deps.cloud}
    for index, (start, end) in enumerate(chunks):
        has_speech = bool(words_in_chunk(pho_words, start, end, last=index == len(chunks) - 1))
        mp3 = workdir / f"chunk-{index}.mp3"
        if has_speech:
            audio.cut_mp3(wav, start, end, mp3, runner)
        for provider, transcribe in deps.cloud.items():
            texts[provider].append(transcribe(mp3) if has_speech else "")
        mp3.unlink(missing_ok=True)
        beat.check()

    vocab = vocabulary_terms(deps.vocabulary)
    rendered: dict[str, str] = {}
    raw: dict[str, str] = {}
    final_cues: dict[str, list[OutCue]] = {}
    cleanup_stats: Counter[str] = Counter()
    stats: dict[str, int] = {
        "audio_seconds": int(duration),
        "chunks": len(chunks),
        "pho_words": len(pho_words),
        "zoom_cues": len(zoom_cues),
    }
    cleanup_started = deps.clock()  # trần dọn chữ tính cho cả việc, mọi bên chép chữ chia nhau
    for provider, provider_texts in texts.items():
        merged = merge_transcript(pho_words, chunks, provider_texts, zoom_cues, vocabulary=vocab)
        stats.update({f"{provider}_{key}": value for key, value in merged.stats.items()})
        if deps.cleanup is None:
            rendered[provider] = render_vtt(merged.cues)
            final_cues[provider] = merged.cues
            continue
        cleaned = cleanup_cues(
            merged.cues,
            deps.cleanup,
            deps.vocabulary,
            budget_seconds=max(0.0, BUDGET_SECONDS - (deps.clock() - cleanup_started)),
            clock=deps.clock,
            checkpoint=beat.check,
        )
        raw[provider] = render_vtt(merged.cues)
        rendered[provider] = render_vtt(cleaned.cues)
        final_cues[provider] = cleaned.cues
        cleanup_stats.update(cleaned.stats)
    stats.update(cleanup_stats)
    return rendered, raw, stats, final_cues


def process_job(job: Job, deps: Deps) -> str:
    """Chạy trọn một việc. Trả `done`, `failed` hoặc `lost`. Thư mục tạm luôn bị xoá, kể cả khi lỗi."""
    workdir = Path(tempfile.mkdtemp(prefix=WORKDIR_PREFIX, dir=deps.work_dir))
    beat = _Heartbeat(deps.api, job, deps.heartbeat_seconds)
    beat.start()
    try:
        rendered, raw, stats, cues = _transcribe(job, workdir, deps, beat)
        keys: dict[str, str] = {}
        for provider, text in rendered.items():
            if provider in raw:
                deps.store.upload_vtt(f"{job.output_prefix}transcript.{provider}.raw.vtt", raw[provider])
            key = f"{job.output_prefix}transcript.{provider}.vtt"
            deps.store.upload_vtt(key, text)
            keys[provider] = key
        beat.check()
        _submit_chapters(job, deps, cues, stats)
        beat.check()
        deps.api.complete(job, keys, stats)
        log.info("job done id=%s", job.job_id)
        if stats.get("cleanup_batches_failed", 0) > 0:
            log.warning(
                "job done with raw cleanup batches id=%s batches_failed=%d cues_total=%d",
                job.job_id,
                stats["cleanup_batches_failed"],
                stats.get("cleanup_cues_total", 0),
            )
            try:
                capture_cleanup_incomplete(stats["cleanup_batches_failed"], stats.get("cleanup_cues_total", 0))
            except Exception as error:  # việc đã complete; lỗi gửi báo động không được biến nó thành failed
                log.warning("cleanup alert not sent id=%s cause=%s", job.job_id, type(error).__name__)
        return "done"
    except (_LeaseLostError, LeaseLost):
        log.warning("job lost id=%s", job.job_id)
        return "lost"
    except Exception as error:
        return _report_failure(job, deps, _error_code(error), error)
    finally:
        beat.stop()
        shutil.rmtree(workdir, ignore_errors=True)


def _submit_chapters(job: Job, deps: Deps, cues: dict[str, list[OutCue]], stats: dict[str, int]) -> None:
    """Chỉ cho việc của video và khi bước gợi ý bật. Lỗi (Gemini hay API) KHÔNG làm hỏng việc chép chữ: ghi `chapters_failed=1`
    vào `stats` và log mã ngắn. Mất lease vẫn là mất việc (ném lên cho `process_job` xử lý)."""
    if deps.chapters is None or job.bai_viet_id is None or not cues:
        return
    source = cues.get("gemini") or next(iter(cues.values()))
    try:
        chapters = deps.chapters(source, float(stats.get("audio_seconds", 0)))
        if chapters:
            deps.api.chapters(job, [(chapter.start_sec, chapter.title) for chapter in chapters])
        stats["chapters_suggested"] = len(chapters)
    except LeaseLost:
        raise
    except (ChapterError, ApiError) as error:
        stats["chapters_failed"] = 1
        log.warning("chapters skipped id=%s code=%s", job.job_id, error.code)


def _error_code(error: Exception) -> str:
    if isinstance(error, (CloudError, AudioError, R2Error, ApiError)):
        return error.code
    if isinstance(error, AsrError):
        return AsrError.code
    return "internal_error"


def _report_failure(job: Job, deps: Deps, code: str, error: Exception) -> str:
    log.error("job failed id=%s code=%s type=%s", job.job_id, code, type(error).__name__)
    capture_job_error(error, code)
    try:
        deps.api.fail(job, code)
    except LeaseLost:
        return "lost"
    except ApiError as api_error:
        log.error("could not report failure id=%s code=%s", job.job_id, api_error.code)
    return "failed"


def run_batch(deps: Deps, health: HealthState | None = None) -> BatchResult:
    """Giành việc lần lượt tới khi API trả 204. Một việc một lúc; việc đang chạy không bị cắt giữa chừng."""
    result = BatchResult()
    seen: set[str] = set()
    while True:
        try:
            job = deps.api.claim()
        except ApiError as error:
            log.error("claim failed code=%s", error.code)
            result.api_error = True
            break
        if job is None:
            break
        if job.job_id in seen:
            log.error("job claimed twice in one run id=%s", job.job_id)
            break
        seen.add(job.job_id)
        if health:
            health.set_running(job.job_id)
        outcome = process_job(job, deps)
        if outcome == "done":
            result.done += 1
        elif outcome == "lost":
            result.lost += 1
        else:
            result.failed += 1
    deps.asr.unload()
    return result


def seconds_until_next_run(now: datetime, start_hour: int, zone: ZoneInfo) -> float:
    """Số giây từ `now` tới lần `start_hour:00` kế tiếp (giờ `zone`), luôn dương."""
    local = now.astimezone(zone)
    target = local.replace(hour=start_hour, minute=0, second=0, microsecond=0)
    if target <= local:
        target += timedelta(days=1)
    return (target - local).total_seconds()


def purge_stale_workdirs(base: str | None) -> int:
    """Xoá thư mục tạm còn sót của một tiến trình đã chết giữa chừng. Trả số thư mục đã xoá."""
    root = Path(base) if base else Path(tempfile.gettempdir())
    removed = 0
    for path in root.glob(f"{WORKDIR_PREFIX}*"):
        if path.is_dir():
            shutil.rmtree(path, ignore_errors=True)
            removed += 1
    return removed
