"""Điểm vào: `python -m hnca_stt` (nhịp hằng đêm) hoặc `python -m hnca_stt --once` (chạy một lượt ngay rồi thoát)."""

from __future__ import annotations

import argparse
import logging
import os
import signal
import sys
import threading
from datetime import UTC, datetime, timedelta
from pathlib import Path
from urllib.parse import urlencode, urlsplit, urlunsplit
from zoneinfo import ZoneInfo

import httpx

from .api_client import ApiClient
from .asr import Transcriber
from .chapters import GeminiChapterSuggester
from .cleanup import CleanupStep
from .cleanup_anthropic import AnthropicCleaner
from .cleanup_gemini import GeminiCleaner
from .cleanup_openai import OpenAICleaner
from .cloud_gemini import GeminiTranscriber
from .cloud_openai import OpenAITranscriber, build_prompt
from .config import Config, ConfigError, load_config, load_vocabulary
from .healthz import HealthState, serve_health
from .observability import init_observability
from .r2 import R2Store
from .runner import SLEEP_STEP_SECONDS, BatchResult, Deps, purge_stale_workdirs, run_batch, seconds_until_next_run

log = logging.getLogger("hnca_stt")

VOCABULARY_PATH = Path(__file__).resolve().parent.parent / "vocabulary.txt"
KUMA_TIMEOUT_SECONDS = 15.0


def build_deps(config: Config) -> Deps:
    vocabulary = load_vocabulary(config.vocabulary_path)
    cloud = {}
    if "openai" in config.cloud_providers and config.openai_api_key:
        cloud["openai"] = OpenAITranscriber(config.openai_api_key, config.openai_model, build_prompt(vocabulary)).transcribe
    if "gemini" in config.cloud_providers and config.gemini_api_key:
        cloud["gemini"] = GeminiTranscriber(config.gemini_api_key, config.gemini_model, vocabulary).transcribe
    cleanup = None
    if config.cleanup_model:
        if config.cleanup_provider == "gemini" and config.gemini_api_key:
            cleanup = CleanupStep("gemini", GeminiCleaner(config.gemini_api_key, config.cleanup_model).rewrite)
        elif config.cleanup_provider == "openai" and config.openai_api_key:
            cleanup = CleanupStep("openai", OpenAICleaner(config.openai_api_key, config.cleanup_model).rewrite)
        elif config.cleanup_provider == "anthropic" and config.anthropic_api_key:
            cleanup = CleanupStep("anthropic", AnthropicCleaner(config.anthropic_api_key, config.cleanup_model).rewrite)
    chapters = None
    if config.chapters_provider == "gemini" and config.gemini_api_key and config.chapters_model:
        chapters = GeminiChapterSuggester(config.gemini_api_key, config.chapters_model)
    return Deps(
        api=ApiClient(config.api_base_url, config.service_token),
        store=R2Store.from_config(config),
        asr=Transcriber(config.model_dir, config.cpu_threads),
        cloud=cloud,
        vocabulary=vocabulary,
        cleanup=cleanup,
        chapters=chapters,
        work_dir=config.work_dir,
    )


def kuma_push(url: str, result: BatchResult, client: httpx.Client | None = None) -> None:
    """Báo Kuma một lượt chạy xong: `up` khi không việc nào hỏng, `down` khi có. `msg` chỉ có số đếm.

    Mã HTTP không 2xx (vd 403 từ Cloudflare Access) hay lỗi mạng chỉ ghi `warning`; log không chứa URL hay token."""
    parts = urlsplit(url)
    query = urlencode(
        {
            "status": "up" if result.healthy else "down",
            "msg": f"done={result.done} failed={result.failed} lost={result.lost} api_error={int(result.api_error)}",
        }
    )
    target = urlunsplit(parts._replace(query=query))
    owned = client is None
    client = client or httpx.Client(timeout=KUMA_TIMEOUT_SECONDS)
    try:
        response = client.get(target)
    except httpx.HTTPError:
        log.warning("kuma push failed")
        return
    finally:
        if owned:
            client.close()
    if not response.is_success:
        log.warning("kuma push rejected status=%d", response.status_code)


def serve(config: Config, deps: Deps, health: HealthState, stop: threading.Event, *, once: bool) -> None:
    zone = ZoneInfo(config.timezone)
    while not stop.is_set():
        if not once:
            delay = seconds_until_next_run(datetime.now(UTC), config.start_hour, zone)
            health.set_sleeping(datetime.now(UTC) + timedelta(seconds=delay))
            deadline = datetime.now(UTC) + timedelta(seconds=delay)
            while not stop.is_set() and datetime.now(UTC) < deadline:
                stop.wait(min(SLEEP_STEP_SECONDS, max(0.0, (deadline - datetime.now(UTC)).total_seconds())))
            if stop.is_set():
                return
        health.set_running()
        result = run_batch(deps, health)
        health.set_run_finished(result.done, result.failed, result.lost, result.api_error)
        log.info(
            "run finished done=%d failed=%d lost=%d api_error=%s",
            result.done,
            result.failed,
            result.lost,
            result.api_error,
        )
        if config.kuma_push_url:
            kuma_push(config.kuma_push_url, result)
        if once:
            return


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="hnca_stt")
    parser.add_argument("--once", action="store_true", help="chạy một lượt ngay (giành việc tới khi hết) rồi thoát")
    args = parser.parse_args(argv)

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    for noisy in ("httpx", "httpcore", "boto3", "botocore", "urllib3", "faster_whisper"):
        logging.getLogger(noisy).setLevel(logging.WARNING)

    try:
        config = load_config(os.environ, VOCABULARY_PATH)
    except ConfigError as error:
        print(f"hnca_stt: {error}", file=sys.stderr)  # noqa: T201 - trước khi logging dùng được
        return error.exit_code
    init_observability(config.sentry_dsn, os.environ.get("SOURCE_COMMIT"))
    if not config.kuma_push_url:
        log.warning("STT_KUMA_PUSH_URL is not set: no heartbeat will be pushed after a run")

    removed = purge_stale_workdirs(config.work_dir)
    if removed:
        log.warning("removed %d leftover work directories", removed)

    deps = build_deps(config)
    health = HealthState()
    server = serve_health(health, config.health_port)
    stop = threading.Event()
    signal.signal(signal.SIGTERM, lambda *_: stop.set())
    signal.signal(signal.SIGINT, lambda *_: stop.set())
    try:
        serve(config, deps, health, stop, once=args.once)
    finally:
        server.shutdown()
    return 0


if __name__ == "__main__":
    sys.exit(main())
