"""Thành phần giả cho test của runner: API, R2, nhận dạng, đám mây, ffmpeg. Không mạng, không model thật."""

from __future__ import annotations

import re
import threading
from pathlib import Path

from hnca_stt.api_client import ApiError, Job, LeaseLost
from hnca_stt.chunking import Segment
from hnca_stt.merge import Word
from hnca_stt.r2 import R2Error

from .helpers import write_silent_wav

SECRET_MARKER = "BÍ-MẬT-TIẾNG-LỚP"
TOKEN = "service-token-" + "q" * 30
AUDIO_KEY = "zoom-recordings/12/34/abcdef0123456789/f1.m4a"
ZOOM_KEY = "zoom-recordings/12/34/abcdef0123456789/f1.vtt"
PREFIX = "zoom-recordings/12/34/abcdef0123456789/"
LEASE = "99999999-8888-7777-6666-555555555555"
AUDIO_SECONDS = 500.0

ZOOM_VTT = f"""WEBVTT

1
00:00:10.000 --> 00:00:12.000
Cô Lan: xin chào các bạn

2
00:06:40.000 --> 00:06:42.000
Anh Nam: {SECRET_MARKER} nhé
"""


def make_job(job_id: str = "5", zoom: bool = True, bai_viet_id: str | None = None) -> Job:
    return Job(
        job_id=job_id,
        lease_token=LEASE,
        audio_r2_key=AUDIO_KEY,
        zoom_vtt_r2_key=ZOOM_KEY if zoom else None,
        output_prefix=PREFIX,
        bai_viet_id=bai_viet_id,
    )


class FakeApi:
    def __init__(self, jobs: list[Job | Exception] | None = None) -> None:
        self.jobs = list(jobs or [])
        self.events: list[str] = []
        self.heartbeats = 0
        self.completed: list[tuple[Job, dict[str, str], dict[str, int | float]]] = []
        self.failed: list[tuple[Job, str]] = []
        self.heartbeat_error: Exception | None = None
        self.complete_error: Exception | None = None
        self.fail_error: Exception | None = None
        self.chapters_posted: list[tuple[Job, list[tuple[int, str]]]] = []
        self.chapters_error: Exception | None = None
        self.heartbeat_seen = threading.Event()

    def claim(self) -> Job | None:
        if not self.jobs:
            return None
        nxt = self.jobs.pop(0)
        if isinstance(nxt, Exception):
            raise nxt
        return nxt

    def heartbeat(self, _job: Job) -> None:
        self.heartbeats += 1
        self.heartbeat_seen.set()
        if self.heartbeat_error:
            raise self.heartbeat_error

    def complete(self, job: Job, vtt_keys: dict[str, str], stats: dict[str, int | float]) -> None:
        self.events.append("complete")
        if self.complete_error:
            raise self.complete_error
        self.completed.append((job, vtt_keys, stats))

    def chapters(self, job: Job, chapters: list[tuple[int, str]]) -> None:
        self.events.append("chapters")
        if self.chapters_error:
            raise self.chapters_error
        self.chapters_posted.append((job, chapters))

    def fail(self, job: Job, error_code: str) -> None:
        self.events.append("fail")
        if self.fail_error:
            raise self.fail_error
        self.failed.append((job, error_code))


class FakeStore:
    def __init__(self, api: FakeApi | None = None, objects: dict[str, bytes] | None = None) -> None:
        self.objects = {AUDIO_KEY: f"audio-{SECRET_MARKER}".encode(), ZOOM_KEY: ZOOM_VTT.encode(), **(objects or {})}
        self.uploaded: dict[str, str] = {}
        self.download_dirs: list[Path] = []
        self._api = api

    def download(self, key: str, target: Path) -> None:
        if key not in self.objects:
            raise R2Error("r2_download_failed")
        self.download_dirs.append(target.parent)
        target.write_bytes(self.objects[key])

    def upload_vtt(self, key: str, text: str) -> None:
        if self._api:
            self._api.events.append("upload")
        self.uploaded[key] = text


class FakeAsr:
    """Trả hai đoạn nói: một ở khúc đầu (10 s) và một ở khúc sau (400 s)."""

    def __init__(
        self, segments: list[Segment] | None = None, error: Exception | None = None, wait_for: threading.Event | None = None
    ) -> None:
        self.segments = segments if segments is not None else default_segments()
        self.error = error
        self.wait_for = wait_for
        self.unloaded = 0
        self.wavs: list[Path] = []

    def transcribe(self, wav: Path) -> list[Segment]:
        self.wavs.append(wav)
        if self.wait_for is not None:
            self.wait_for.wait(timeout=5)
        if self.error:
            raise self.error
        return self.segments

    def unload(self) -> None:
        self.unloaded += 1


def default_segments() -> list[Segment]:
    first = [Word(t, 10.0 + i * 0.4, 10.4 + i * 0.4, 0.9) for i, t in enumerate(["xin", "chào", "các", "bạn"])]
    second = [Word(t, 400.0 + i * 0.4, 400.4 + i * 0.4, 0.9) for i, t in enumerate(f"{SECRET_MARKER} nhé".split())]
    return [Segment(10.0, 11.6, first), Segment(400.0, 400.8, second)]


class FakeCloud:
    """Trả chữ theo số thứ tự khúc đọc từ tên file `chunk-<i>.mp3`; `fail_chunk` ném `error` ở khúc đó."""

    def __init__(self, texts: list[str], fail_chunk: int | None = None, error: Exception | None = None) -> None:
        self.texts = texts
        self.fail_chunk = fail_chunk
        self.error = error
        self.calls: list[int] = []

    def __call__(self, mp3: Path) -> str:
        index = int(re.search(r"chunk-(\d+)\.mp3", mp3.name).group(1))  # type: ignore[union-attr]
        self.calls.append(index)
        if index == self.fail_chunk and self.error:
            raise self.error
        return self.texts[index]


class FakeFfmpeg:
    def __init__(self, fail: bool = False) -> None:
        self.fail = fail
        self.cuts: list[list[str]] = []

    def __call__(self, args: list[str], **_kwargs: object):
        import subprocess

        if self.fail:
            return subprocess.CompletedProcess(args, 1, b"", b"")
        target = Path(args[-1])
        if target.suffix == ".wav":
            write_silent_wav(target, AUDIO_SECONDS)
        else:
            self.cuts.append(list(args))
            target.write_bytes(b"mp3")
        return subprocess.CompletedProcess(args, 0, b"", b"")


__all__ = ["ApiError", "LeaseLost"]
