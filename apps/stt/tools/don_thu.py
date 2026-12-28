"""Chạy thử bước dọn chữ trên một file VTT, ngoài dịch vụ.

    python tools/don_thu.py <in.vtt> <out.vtt>

Nhà cung cấp và khoá lấy từ biến môi trường như dịch vụ (`STT_CLEANUP_PROVIDER`, `STT_CLEANUP_MODEL`, `GEMINI_API_KEY`,
`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`); không cần biến R2 hay API của dịch vụ. Ghi VTT đã dọn ra `out.vtt` và in `stats`
(chỉ khoá và số đếm) ra stderr; không in chữ.
"""

from __future__ import annotations

import os
import sys
from collections.abc import Callable, Mapping
from pathlib import Path

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from hnca_stt.__main__ import VOCABULARY_PATH, build_deps  # noqa: E402
from hnca_stt.cleanup import CleanupStep, cleanup_cues  # noqa: E402
from hnca_stt.config import (  # noqa: E402
    CLEANUP_DEFAULT_MODELS,
    CLEANUP_PROVIDERS,
    EXIT_INVALID_ENV,
    EXIT_MISSING_ENV,
    Config,
    ConfigError,
)
from hnca_stt.vtt import render_vtt  # noqa: E402
from tools.vtt_doc import parse_vtt  # noqa: E402

KEY_VARIABLES = {"gemini": "GEMINI_API_KEY", "openai": "OPENAI_API_KEY", "anthropic": "ANTHROPIC_API_KEY"}
EXIT_USAGE = 2
_UNUSED = "unused"

StepFactory = Callable[[Mapping[str, str]], tuple[CleanupStep, list[str]]]


def _setting(env: Mapping[str, str], name: str) -> str | None:
    value = env.get(name)
    return value.strip() if value is not None and value.strip() else None


def build_step(env: Mapping[str, str]) -> tuple[CleanupStep, list[str]]:
    """Bước dọn và từ điển, dựng bằng `build_deps` của dịch vụ để không lệch cách nối nhà cung cấp.

    Thiếu hoặc sai biến ⇒ `ConfigError` mang tên biến."""
    provider = (_setting(env, "STT_CLEANUP_PROVIDER") or "").lower()
    if provider not in CLEANUP_PROVIDERS:
        raise ConfigError("invalid_env", ["STT_CLEANUP_PROVIDER"], EXIT_INVALID_ENV)
    keys = {name: _setting(env, name) for name in KEY_VARIABLES.values()}
    model = _setting(env, "STT_CLEANUP_MODEL") or CLEANUP_DEFAULT_MODELS.get(provider)
    missing = [KEY_VARIABLES[provider]] if keys[KEY_VARIABLES[provider]] is None else []
    if model is None:
        missing.append("STT_CLEANUP_MODEL")
    if missing:
        raise ConfigError("missing_env", missing, EXIT_MISSING_ENV)
    config = Config(
        api_base_url="https://unused.invalid",
        service_token=_UNUSED,
        r2_endpoint="https://unused.invalid",
        r2_bucket=_UNUSED,
        r2_access_key_id=_UNUSED,
        r2_secret_access_key=_UNUSED,
        cloud_providers=(),
        openai_api_key=keys["OPENAI_API_KEY"],
        gemini_api_key=keys["GEMINI_API_KEY"],
        openai_model=_UNUSED,
        gemini_model=_UNUSED,
        model_dir=_UNUSED,
        cpu_threads=1,
        start_hour=0,
        timezone="UTC",
        work_dir=None,
        kuma_push_url=None,
        health_port=1,
        vocabulary_path=VOCABULARY_PATH,
        cleanup_provider=provider,
        cleanup_model=model,
        anthropic_api_key=keys["ANTHROPIC_API_KEY"],
    )
    deps = build_deps(config)
    if deps.cleanup is None:
        raise ConfigError("invalid_env", ["STT_CLEANUP_PROVIDER"], EXIT_INVALID_ENV)
    return deps.cleanup, deps.vocabulary


def main(argv: list[str] | None = None, *, env: Mapping[str, str] | None = None, make_step: StepFactory = build_step) -> int:
    args = sys.argv[1:] if argv is None else argv
    if len(args) != 2:
        print("cách dùng: don_thu.py <in.vtt> <out.vtt>", file=sys.stderr)
        return EXIT_USAGE
    source, target = Path(args[0]), Path(args[1])
    if target.resolve() == source.resolve():
        print("don_thu: file ra trùng file vào", file=sys.stderr)
        return EXIT_USAGE
    try:
        cues = parse_vtt(source.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError) as error:
        print(f"don_thu: {type(error).__name__}", file=sys.stderr)
        return 1
    if not cues:
        print("don_thu: file vào không có cue nào", file=sys.stderr)
        return 1
    try:
        step, vocabulary = make_step(os.environ if env is None else env)
    except ConfigError as error:
        print(f"don_thu: {error}", file=sys.stderr)
        return error.exit_code
    result = cleanup_cues(cues, step, vocabulary)
    try:
        target.write_text(render_vtt(result.cues), encoding="utf-8")
    except OSError as error:
        print(f"don_thu: {type(error).__name__}", file=sys.stderr)
        return 1
    for key in sorted(result.stats):
        print(f"{key}={result.stats[key]}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
