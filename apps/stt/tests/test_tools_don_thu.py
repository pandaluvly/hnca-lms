"""`tools/don_thu.py` với nhà cung cấp giả: không mạng, không khoá thật, chữ do người viết test tự nghĩ ra."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from hnca_stt.__main__ import VOCABULARY_PATH
from hnca_stt.cleanup import CleanupError, CleanupStep
from hnca_stt.config import load_vocabulary
from hnca_stt.vtt import OutCue, render_vtt
from tools import don_thu
from tools.vtt_doc import parse_vtt

SECRET = "BÍ-MẬT-TIẾNG-LỚP"
VOCAB = ["AI", "landing page"]
CUES = [
    OutCue(0.0, 2.5, "Cô Lan", f"hôm nay mình hoc ve {SECRET} nhé các bạn"),
    OutCue(2.5, 5.0, None, "dạ em nghe rồi ạ thưa cô giáo"),
    OutCue(5.0, 9.0, "Anh Nam", "cái landing page này làm bằng ai đó cô ơi"),
]


def fix(text: str) -> str:
    return text.replace("hoc ve", "học về").replace("làm bằng ai đó", "làm bằng AI đó") + "."


def good(batch: list[dict[str, Any]], _vocabulary: list[str]) -> list[dict[str, Any]]:
    return [{"i": item["i"], "text": fix(item["text"])} for item in batch]


def step_of(rewrite: Callable[..., Any]) -> Callable[[dict[str, str]], tuple[CleanupStep, list[str]]]:
    return lambda _env: (CleanupStep("gemini", rewrite), VOCAB)


@pytest.fixture
def files(tmp_path: Path) -> tuple[Path, Path]:
    source = tmp_path / "in.vtt"
    source.write_text(render_vtt(CUES), encoding="utf-8")
    return source, tmp_path / "out.vtt"


def test_cleaned_text_is_written_with_the_original_timings_and_speakers(
    files: tuple[Path, Path], capsys: pytest.CaptureFixture[str]
) -> None:
    source, target = files

    assert don_thu.main([str(source), str(target)], env={}, make_step=step_of(good)) == 0

    out = parse_vtt(target.read_text(encoding="utf-8"))
    assert [c.text for c in out] == [fix(c.text) for c in CUES]
    assert [(c.start, c.end, c.speaker) for c in out] == [(c.start, c.end, c.speaker) for c in CUES]
    err = capsys.readouterr().err
    assert "cleanup_cues_total=3" in err and "cleanup_cues_changed=3" in err and "cleanup_batches_failed=0" in err
    assert SECRET not in err


def test_forged_timings_and_speakers_in_the_reply_are_ignored(files: tuple[Path, Path]) -> None:
    source, target = files

    def forged(batch: list[dict[str, Any]], _vocabulary: list[str]) -> list[dict[str, Any]]:
        return [{"i": item["i"], "text": fix(item["text"]), "start": 99.0, "end": 100.0, "speaker": "Kẻ lạ"} for item in batch]

    assert don_thu.main([str(source), str(target)], env={}, make_step=step_of(forged)) == 0

    out = parse_vtt(target.read_text(encoding="utf-8"))
    assert [(c.start, c.end, c.speaker) for c in out] == [(c.start, c.end, c.speaker) for c in CUES]


def test_a_reply_that_runs_but_breaks_the_contract_keeps_the_raw_text(
    files: tuple[Path, Path], capsys: pytest.CaptureFixture[str]
) -> None:
    source, target = files

    def shifted(batch: list[dict[str, Any]], _vocabulary: list[str]) -> list[dict[str, Any]]:
        return [{"i": item["i"] + 1, "text": fix(item["text"])} for item in batch]

    assert don_thu.main([str(source), str(target)], env={}, make_step=step_of(shifted)) == 0

    assert [c.text for c in parse_vtt(target.read_text(encoding="utf-8"))] == [c.text for c in CUES]
    err = capsys.readouterr().err
    assert "cleanup_batches_failed=1" in err and "cleanup_gemini_invalid=1" in err and "cleanup_cues_changed=0" in err


def test_a_provider_that_times_out_still_writes_the_raw_vtt(files: tuple[Path, Path], capsys: pytest.CaptureFixture[str]) -> None:
    source, target = files

    def timeout(_batch: list[dict[str, Any]], _vocabulary: list[str]) -> list[dict[str, Any]]:
        raise CleanupError("cleanup_gemini_timeout")

    assert don_thu.main([str(source), str(target)], env={}, make_step=step_of(timeout)) == 0

    assert [c.text for c in parse_vtt(target.read_text(encoding="utf-8"))] == [c.text for c in CUES]
    assert "cleanup_gemini_timeout=1" in capsys.readouterr().err


def test_the_vocabulary_reaches_the_provider(files: tuple[Path, Path]) -> None:
    source, target = files
    seen: list[list[str]] = []

    def spy(batch: list[dict[str, Any]], vocabulary: list[str]) -> list[dict[str, Any]]:
        seen.append(vocabulary)
        return good(batch, vocabulary)

    don_thu.main([str(source), str(target)], env={}, make_step=step_of(spy))

    assert seen == [VOCAB]


def test_input_without_cues_fails_and_writes_nothing(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    source = tmp_path / "in.vtt"
    source.write_text("WEBVTT\n\n", encoding="utf-8")
    target = tmp_path / "out.vtt"

    assert don_thu.main([str(source), str(target)], env={}, make_step=step_of(good)) == 1

    assert not target.exists()
    assert "don_thu:" in capsys.readouterr().err


def test_missing_input_fails_and_writes_nothing(tmp_path: Path) -> None:
    target = tmp_path / "out.vtt"

    assert don_thu.main([str(tmp_path / "none.vtt"), str(target)], env={}, make_step=step_of(good)) == 1
    assert not target.exists()


def test_output_may_not_overwrite_the_input(files: tuple[Path, Path]) -> None:
    source, _ = files
    before = source.read_text(encoding="utf-8")

    assert don_thu.main([str(source), str(source)], env={}, make_step=step_of(good)) == 2
    assert source.read_text(encoding="utf-8") == before


def test_wrong_argument_count_is_a_usage_error() -> None:
    assert don_thu.main(["only-one.vtt"], env={}, make_step=step_of(good)) == 2


@pytest.mark.parametrize(
    ("env", "code", "names"),
    [
        ({}, 64, ["STT_CLEANUP_PROVIDER"]),
        ({"STT_CLEANUP_PROVIDER": "none"}, 64, ["STT_CLEANUP_PROVIDER"]),
        ({"STT_CLEANUP_PROVIDER": "bard", "GEMINI_API_KEY": "g-fake"}, 64, ["STT_CLEANUP_PROVIDER"]),
        ({"STT_CLEANUP_PROVIDER": "gemini"}, 78, ["GEMINI_API_KEY"]),
        ({"STT_CLEANUP_PROVIDER": "openai", "OPENAI_API_KEY": "o-fake"}, 78, ["STT_CLEANUP_MODEL"]),
        ({"STT_CLEANUP_PROVIDER": "anthropic", "STT_CLEANUP_MODEL": "m-fake"}, 78, ["ANTHROPIC_API_KEY"]),
    ],
)
def test_bad_environment_exits_with_the_variable_name_and_no_value(
    files: tuple[Path, Path], capsys: pytest.CaptureFixture[str], env: dict[str, str], code: int, names: list[str]
) -> None:
    source, target = files

    assert don_thu.main([str(source), str(target)], env=env) == code

    err = capsys.readouterr().err
    assert all(name in err for name in names)
    assert "fake" not in err
    assert not target.exists()


@pytest.mark.parametrize(
    "env",
    [
        {"STT_CLEANUP_PROVIDER": "gemini", "GEMINI_API_KEY": "g-fake"},
        {"STT_CLEANUP_PROVIDER": "openai", "OPENAI_API_KEY": "o-fake", "STT_CLEANUP_MODEL": "m-fake"},
        {"STT_CLEANUP_PROVIDER": "anthropic", "ANTHROPIC_API_KEY": "a-fake", "STT_CLEANUP_MODEL": "m-fake"},
    ],
)
def test_default_builder_makes_the_step_of_the_chosen_provider_with_the_shared_vocabulary(env: dict[str, str]) -> None:
    step, vocabulary = don_thu.build_step(env)

    assert step.provider == env["STT_CLEANUP_PROVIDER"]
    assert vocabulary == load_vocabulary(VOCABULARY_PATH)
    assert vocabulary
