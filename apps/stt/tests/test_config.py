from __future__ import annotations

from pathlib import Path

import pytest

from hnca_stt.config import EXIT_INVALID_ENV, EXIT_MISSING_ENV, ConfigError, load_config, load_vocabulary

TOKEN = "t" * 40
BASE = {
    "STT_API_BASE_URL": "https://api.example.test/",
    "STT_SERVICE_TOKEN": TOKEN,
    "R2_ENDPOINT": "https://acct.r2.example.test",
    "R2_BUCKET": "hnca-test",
    "R2_ACCESS_KEY_ID": "AKIA-FAKE-ID",
    "R2_SECRET_ACCESS_KEY": "fake-secret-value-for-test",
    "STT_MODEL_DIR": "/models/pho",
    "STT_CLOUD_PROVIDER": "openai",
    "OPENAI_API_KEY": "sk-fake-openai",
}
VOCAB = Path("vocabulary.txt")


def env(**changes: str | None) -> dict[str, str]:
    merged: dict[str, str | None] = {**BASE, **changes}
    return {k: v for k, v in merged.items() if v is not None}


def test_defaults() -> None:
    config = load_config(env(), VOCAB)

    assert config.api_base_url == "https://api.example.test"
    assert config.cloud_providers == ("openai",)
    assert (config.cpu_threads, config.start_hour, config.timezone) == (4, 1, "Asia/Ho_Chi_Minh")
    assert (config.openai_model, config.gemini_model) == ("gpt-transcribe", "gemini-3.5-transcribe")
    assert config.kuma_push_url is None and config.health_port == 8080


@pytest.mark.parametrize(
    ("provider", "needs", "expected"),
    [
        ("openai", {"OPENAI_API_KEY": None}, ["OPENAI_API_KEY"]),
        ("gemini", {"OPENAI_API_KEY": None}, ["GEMINI_API_KEY"]),
        ("both", {"OPENAI_API_KEY": None, "GEMINI_API_KEY": None}, ["GEMINI_API_KEY", "OPENAI_API_KEY"]),
        ("both", {"GEMINI_API_KEY": None}, ["GEMINI_API_KEY"]),
    ],
)
def test_missing_key_for_the_enabled_provider_exits_with_the_variable_name(
    provider: str, needs: dict[str, str | None], expected: list[str]
) -> None:
    with pytest.raises(ConfigError) as caught:
        load_config(env(STT_CLOUD_PROVIDER=provider, **needs), VOCAB)

    assert caught.value.exit_code == EXIT_MISSING_ENV
    assert caught.value.names == expected


def test_a_key_for_a_provider_that_is_off_is_not_required() -> None:
    config = load_config(env(STT_CLOUD_PROVIDER="gemini", OPENAI_API_KEY=None, GEMINI_API_KEY="g-fake"), VOCAB)

    assert config.cloud_providers == ("gemini",)
    assert config.openai_api_key is None


def test_both_enables_both_providers() -> None:
    config = load_config(env(STT_CLOUD_PROVIDER="BOTH", GEMINI_API_KEY="g-fake"), VOCAB)

    assert config.cloud_providers == ("openai", "gemini")


@pytest.mark.parametrize(
    "name",
    [
        "STT_API_BASE_URL",
        "STT_SERVICE_TOKEN",
        "R2_ENDPOINT",
        "R2_BUCKET",
        "R2_ACCESS_KEY_ID",
        "R2_SECRET_ACCESS_KEY",
        "STT_MODEL_DIR",
        "STT_CLOUD_PROVIDER",
    ],
)
def test_every_required_variable_missing_or_blank_exits_with_its_name(name: str) -> None:
    for value in (None, "", "   "):
        with pytest.raises(ConfigError) as caught:
            load_config(env(**{name: value}), VOCAB)
        assert caught.value.exit_code == EXIT_MISSING_ENV
        assert caught.value.names == [name]


def test_error_messages_carry_names_and_never_values() -> None:
    with pytest.raises(ConfigError) as caught:
        load_config(env(OPENAI_API_KEY=None, R2_SECRET_ACCESS_KEY=None), VOCAB)

    message = str(caught.value)
    assert "OPENAI_API_KEY" in message and "R2_SECRET_ACCESS_KEY" in message
    for secret in (TOKEN, "fake-secret-value-for-test", "AKIA-FAKE-ID"):
        assert secret not in message


@pytest.mark.parametrize(
    "changes",
    [
        {"STT_CLOUD_PROVIDER": "whisper"},
        {"STT_SERVICE_TOKEN": "short"},
        {"STT_API_BASE_URL": "api.example.test"},
        {"R2_ENDPOINT": "http://insecure.example.test"},
        {"STT_CPU_THREADS": "many"},
        {"STT_CPU_THREADS": "0"},
        {"STT_START_HOUR": "24"},
        {"STT_HEALTH_PORT": "70000"},
    ],
)
def test_invalid_values_exit_with_the_invalid_code_and_the_variable_name(changes: dict[str, str]) -> None:
    with pytest.raises(ConfigError) as caught:
        load_config(env(**changes), VOCAB)

    assert caught.value.exit_code == EXIT_INVALID_ENV
    assert caught.value.names == list(changes)


def test_overrides_are_read() -> None:
    config = load_config(
        env(
            STT_CPU_THREADS="2",
            STT_START_HOUR="3",
            STT_OPENAI_MODEL="m1",
            STT_KUMA_PUSH_URL="https://kuma.example.test/api/push/x",
        ),
        VOCAB,
    )

    assert (config.cpu_threads, config.start_hour, config.openai_model) == (2, 3, "m1")
    assert config.kuma_push_url == "https://kuma.example.test/api/push/x"


def test_load_vocabulary_skips_blank_lines(tmp_path: Path) -> None:
    path = tmp_path / "v.txt"
    path.write_text("AI\n\n  landing page  \n", encoding="utf-8")

    assert load_vocabulary(path) == ["AI", "landing page"]


def test_the_vocabulary_file_in_the_repo_is_one_term_per_line_and_not_empty() -> None:
    terms = load_vocabulary(Path(__file__).resolve().parent.parent / "vocabulary.txt")

    assert terms and all(term == term.strip() for term in terms)


# ---- bước dọn chữ ------------------------------------------------------------------------------------------------------------


def test_cleanup_is_off_unless_chosen() -> None:
    for changes in ({}, {"STT_CLEANUP_PROVIDER": None}, {"STT_CLEANUP_PROVIDER": "  "}, {"STT_CLEANUP_PROVIDER": "none"}):
        config = load_config(env(**changes), VOCAB)

        assert config.cleanup_provider == "none"


def test_cleanup_gemini_defaults_to_the_measured_model_and_reuses_the_gemini_key() -> None:
    config = load_config(env(STT_CLEANUP_PROVIDER="GEMINI", GEMINI_API_KEY="g-fake"), VOCAB)

    assert (config.cleanup_provider, config.cleanup_model, config.gemini_api_key) == ("gemini", "gemini-3.8-flash", "g-fake")
    assert config.cloud_providers == ("openai",)


def test_cleanup_model_can_be_overridden() -> None:
    config = load_config(env(STT_CLEANUP_PROVIDER="gemini", GEMINI_API_KEY="g-fake", STT_CLEANUP_MODEL="gemini-x"), VOCAB)

    assert config.cleanup_model == "gemini-x"


def test_cleanup_gemini_without_the_gemini_key_exits_with_its_name_even_when_transcription_is_openai() -> None:
    with pytest.raises(ConfigError) as caught:
        load_config(env(STT_CLEANUP_PROVIDER="gemini", GEMINI_API_KEY=None), VOCAB)

    assert caught.value.exit_code == EXIT_MISSING_ENV and caught.value.names == ["GEMINI_API_KEY"]


@pytest.mark.parametrize("value", ["whisper", "gemini,openai", "yes", "1"])
def test_an_unknown_cleanup_provider_is_invalid_not_silently_off(value: str) -> None:
    with pytest.raises(ConfigError) as caught:
        load_config(env(STT_CLEANUP_PROVIDER=value, GEMINI_API_KEY="g-fake"), VOCAB)

    assert caught.value.exit_code == EXIT_INVALID_ENV and caught.value.names == ["STT_CLEANUP_PROVIDER"]


def test_the_cleanup_model_is_ignored_while_cleanup_is_off() -> None:
    config = load_config(env(STT_CLEANUP_MODEL="gemini-x"), VOCAB)

    assert config.cleanup_provider == "none" and config.cleanup_model is None


@pytest.mark.parametrize(("provider", "key_name"), [("openai", "OPENAI_API_KEY"), ("anthropic", "ANTHROPIC_API_KEY")])
def test_cleanup_openai_and_anthropic_take_the_model_and_key_from_env(provider: str, key_name: str) -> None:
    config = load_config(
        env(STT_CLEANUP_PROVIDER=provider.upper(), STT_CLEANUP_MODEL="model-do-panda", ANTHROPIC_API_KEY="a-fake"), VOCAB
    )

    assert (config.cleanup_provider, config.cleanup_model) == (provider, "model-do-panda")
    assert config.anthropic_api_key == "a-fake"


@pytest.mark.parametrize("provider", ["openai", "anthropic"])
@pytest.mark.parametrize("model", [None, "", "   "])
def test_cleanup_openai_and_anthropic_never_guess_the_model(provider: str, model: str | None) -> None:
    with pytest.raises(ConfigError) as caught:
        load_config(env(STT_CLEANUP_PROVIDER=provider, STT_CLEANUP_MODEL=model, ANTHROPIC_API_KEY="a-fake"), VOCAB)

    assert caught.value.exit_code == EXIT_MISSING_ENV and caught.value.names == ["STT_CLEANUP_MODEL"]


def test_cleanup_anthropic_without_its_key_exits_with_its_name() -> None:
    with pytest.raises(ConfigError) as caught:
        load_config(env(STT_CLEANUP_PROVIDER="anthropic", STT_CLEANUP_MODEL="m", ANTHROPIC_API_KEY=None), VOCAB)

    assert caught.value.exit_code == EXIT_MISSING_ENV and caught.value.names == ["ANTHROPIC_API_KEY"]


def test_cleanup_openai_without_its_key_exits_with_its_name_even_when_transcription_is_gemini() -> None:
    with pytest.raises(ConfigError) as caught:
        load_config(
            env(
                STT_CLOUD_PROVIDER="gemini",
                GEMINI_API_KEY="g",
                STT_CLEANUP_PROVIDER="openai",
                STT_CLEANUP_MODEL="m",
                OPENAI_API_KEY=None,
            ),
            VOCAB,
        )

    assert caught.value.exit_code == EXIT_MISSING_ENV and caught.value.names == ["OPENAI_API_KEY"]


def test_missing_model_and_missing_key_are_reported_together_by_name_only() -> None:
    with pytest.raises(ConfigError) as caught:
        load_config(env(STT_CLEANUP_PROVIDER="anthropic", ANTHROPIC_API_KEY=None), VOCAB)

    assert caught.value.names == ["ANTHROPIC_API_KEY", "STT_CLEANUP_MODEL"]


def test_the_anthropic_key_is_not_needed_while_cleanup_is_not_anthropic() -> None:
    config = load_config(env(ANTHROPIC_API_KEY="a-fake"), VOCAB)

    assert config.cleanup_provider == "none" and config.anthropic_api_key == "a-fake"


# ---- gợi ý chương cho video --------------------------------------------------------------------------------------------------


def test_chapters_are_off_unless_chosen() -> None:
    for changes in ({}, {"STT_CHAPTERS_PROVIDER": None}, {"STT_CHAPTERS_PROVIDER": "  "}, {"STT_CHAPTERS_PROVIDER": "none"}):
        config = load_config(env(**changes), VOCAB)

        assert (config.chapters_provider, config.chapters_model) == ("none", None)


def test_chapters_gemini_needs_the_gemini_key_and_defaults_to_the_measured_model() -> None:
    config = load_config(env(STT_CHAPTERS_PROVIDER="Gemini", GEMINI_API_KEY="g-fake"), VOCAB)
    assert (config.chapters_provider, config.chapters_model) == ("gemini", "gemini-3.8-flash")
    assert (
        load_config(
            env(STT_CHAPTERS_PROVIDER="gemini", GEMINI_API_KEY="g-fake", STT_CHAPTERS_MODEL="gemini-x"), VOCAB
        ).chapters_model
        == "gemini-x"
    )
    with pytest.raises(ConfigError) as caught:
        load_config(env(STT_CHAPTERS_PROVIDER="gemini", GEMINI_API_KEY=None), VOCAB)
    assert caught.value.names == ["GEMINI_API_KEY"]


def test_an_unknown_chapters_provider_is_invalid_not_silently_off() -> None:
    with pytest.raises(ConfigError) as caught:
        load_config(env(STT_CHAPTERS_PROVIDER="openai"), VOCAB)
    assert (caught.value.kind, caught.value.names) == ("invalid_env", ["STT_CHAPTERS_PROVIDER"])
