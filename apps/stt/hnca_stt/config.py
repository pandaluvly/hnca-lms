"""Đọc và kiểm biến môi trường. Thiếu hoặc sai biến ⇒ `ConfigError` mang mã thoát và TÊN biến, không bao giờ mang giá trị."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path

EXIT_MISSING_ENV = 78
EXIT_INVALID_ENV = 64

PROVIDERS = ("openai", "gemini")
CLEANUP_PROVIDERS = ("gemini", "openai", "anthropic")
CLEANUP_DEFAULT_MODELS = {"gemini": "gemini-3.8-flash"}
# Gợi ý chương cho video (tắt mặc định: tiền gọi Gemini cho một buổi dài chưa đo — DR §12.9).
CHAPTERS_PROVIDERS = ("gemini",)
MIN_TOKEN_CHARS = 32


class ConfigError(Exception):
    """Cấu hình không dùng được. `names`: tên các biến có vấn đề; `exit_code`: mã thoát tiến trình."""

    def __init__(self, kind: str, names: list[str], exit_code: int) -> None:
        super().__init__(f"{kind}: {', '.join(names)}")
        self.kind = kind
        self.names = names
        self.exit_code = exit_code


@dataclass(frozen=True, slots=True)
class Config:
    api_base_url: str
    service_token: str
    r2_endpoint: str
    r2_bucket: str
    r2_access_key_id: str
    r2_secret_access_key: str
    cloud_providers: tuple[str, ...]
    openai_api_key: str | None
    gemini_api_key: str | None
    openai_model: str
    gemini_model: str
    model_dir: str
    cpu_threads: int
    start_hour: int
    timezone: str
    work_dir: str | None
    kuma_push_url: str | None
    health_port: int
    vocabulary_path: Path
    sentry_dsn: str | None = None
    cleanup_provider: str = "none"
    cleanup_model: str | None = None
    anthropic_api_key: str | None = None
    chapters_provider: str = "none"
    chapters_model: str | None = None


def _text(env: Mapping[str, str], name: str) -> str | None:
    value = env.get(name)
    return value.strip() if value is not None and value.strip() else None


def _integer(env: Mapping[str, str], name: str, default: int, low: int, high: int, invalid: list[str]) -> int:
    raw = _text(env, name)
    if raw is None:
        return default
    try:
        value = int(raw)
    except ValueError:
        invalid.append(name)
        return default
    if not low <= value <= high:
        invalid.append(name)
    return value


def load_config(env: Mapping[str, str], vocabulary_path: Path) -> Config:
    """Dựng `Config` từ `env`. Biến bắt buộc thiếu ⇒ `ConfigError("missing_env", …, 78)`; biến sai dạng ⇒ `invalid_env`, 64."""
    missing: list[str] = []
    invalid: list[str] = []

    def required(name: str) -> str:
        value = _text(env, name)
        if value is None:
            missing.append(name)
            return ""
        return value

    api_base_url = required("STT_API_BASE_URL").rstrip("/")
    service_token = required("STT_SERVICE_TOKEN")
    r2_endpoint = required("R2_ENDPOINT")
    r2_bucket = required("R2_BUCKET")
    r2_access_key_id = required("R2_ACCESS_KEY_ID")
    r2_secret_access_key = required("R2_SECRET_ACCESS_KEY")
    model_dir = required("STT_MODEL_DIR")

    provider_setting = required("STT_CLOUD_PROVIDER").lower()
    if provider_setting in ("both",):
        providers = PROVIDERS
    elif provider_setting in PROVIDERS:
        providers = (provider_setting,)
    else:
        providers = ()
        if provider_setting:
            invalid.append("STT_CLOUD_PROVIDER")

    openai_key = _text(env, "OPENAI_API_KEY")
    gemini_key = _text(env, "GEMINI_API_KEY")
    if "openai" in providers and openai_key is None:
        missing.append("OPENAI_API_KEY")
    if "gemini" in providers and gemini_key is None:
        missing.append("GEMINI_API_KEY")

    cleanup_setting = (_text(env, "STT_CLEANUP_PROVIDER") or "none").lower()
    cleanup_provider = cleanup_setting if cleanup_setting in CLEANUP_PROVIDERS else "none"
    if cleanup_setting != "none" and cleanup_provider == "none":
        invalid.append("STT_CLEANUP_PROVIDER")
    anthropic_key = _text(env, "ANTHROPIC_API_KEY")
    cleanup_keys = {"gemini": gemini_key, "openai": openai_key, "anthropic": anthropic_key}
    cleanup_key_names = {"gemini": "GEMINI_API_KEY", "openai": "OPENAI_API_KEY", "anthropic": "ANTHROPIC_API_KEY"}
    cleanup_model = None
    if cleanup_provider != "none":
        if cleanup_keys[cleanup_provider] is None:
            missing.append(cleanup_key_names[cleanup_provider])
        cleanup_model = _text(env, "STT_CLEANUP_MODEL") or CLEANUP_DEFAULT_MODELS.get(cleanup_provider)
        if cleanup_model is None:
            missing.append("STT_CLEANUP_MODEL")

    chapters_setting = (_text(env, "STT_CHAPTERS_PROVIDER") or "none").lower()
    chapters_provider = chapters_setting if chapters_setting in CHAPTERS_PROVIDERS else "none"
    if chapters_setting != "none" and chapters_provider == "none":
        invalid.append("STT_CHAPTERS_PROVIDER")
    chapters_model = None
    if chapters_provider != "none":
        if gemini_key is None:
            missing.append("GEMINI_API_KEY")
        chapters_model = _text(env, "STT_CHAPTERS_MODEL") or CLEANUP_DEFAULT_MODELS["gemini"]

    if service_token and len(service_token) < MIN_TOKEN_CHARS:
        invalid.append("STT_SERVICE_TOKEN")
    if api_base_url and not api_base_url.startswith(("http://", "https://")):
        invalid.append("STT_API_BASE_URL")
    if r2_endpoint and not r2_endpoint.startswith("https://"):
        invalid.append("R2_ENDPOINT")

    cpu_threads = _integer(env, "STT_CPU_THREADS", 4, 1, 256, invalid)
    start_hour = _integer(env, "STT_START_HOUR", 1, 0, 23, invalid)
    health_port = _integer(env, "STT_HEALTH_PORT", 8080, 1, 65535, invalid)

    if missing:
        raise ConfigError("missing_env", sorted(set(missing)), EXIT_MISSING_ENV)
    if invalid:
        raise ConfigError("invalid_env", sorted(set(invalid)), EXIT_INVALID_ENV)

    return Config(
        api_base_url=api_base_url,
        service_token=service_token,
        r2_endpoint=r2_endpoint,
        r2_bucket=r2_bucket,
        r2_access_key_id=r2_access_key_id,
        r2_secret_access_key=r2_secret_access_key,
        cloud_providers=providers,
        openai_api_key=openai_key,
        gemini_api_key=gemini_key,
        openai_model=_text(env, "STT_OPENAI_MODEL") or "gpt-transcribe",
        gemini_model=_text(env, "STT_GEMINI_MODEL") or "gemini-3.5-transcribe",
        model_dir=model_dir,
        cpu_threads=cpu_threads,
        start_hour=start_hour,
        timezone=_text(env, "STT_TIMEZONE") or "Asia/Ho_Chi_Minh",
        work_dir=_text(env, "STT_WORK_DIR"),
        kuma_push_url=_text(env, "STT_KUMA_PUSH_URL"),
        health_port=health_port,
        vocabulary_path=vocabulary_path,
        sentry_dsn=_text(env, "SENTRY_DSN"),
        cleanup_provider=cleanup_provider,
        cleanup_model=cleanup_model,
        anthropic_api_key=anthropic_key,
        chapters_provider=chapters_provider,
        chapters_model=chapters_model,
    )


def load_vocabulary(path: Path) -> list[str]:
    """Từ điển: một dòng một từ hoặc cụm từ."""
    return [line.strip() for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]
