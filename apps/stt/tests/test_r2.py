from __future__ import annotations

from pathlib import Path

import pytest

from hnca_stt.r2 import R2Error, R2Store


class FakeS3:
    def __init__(self, error: Exception | None = None) -> None:
        self.error = error
        self.downloads: list[tuple[str, str, str]] = []
        self.puts: list[dict[str, object]] = []

    def download_file(self, bucket: str, key: str, target: str) -> None:
        if self.error:
            raise self.error
        self.downloads.append((bucket, key, target))

    def put_object(self, **kwargs: object) -> None:
        if self.error:
            raise self.error
        self.puts.append(kwargs)


def test_download_asks_the_configured_bucket_for_the_key(tmp_path: Path) -> None:
    s3 = FakeS3()

    R2Store("bucket-a", s3).download("zoom-recordings/1/2/ab/f.m4a", tmp_path / "audio.m4a")

    assert s3.downloads == [("bucket-a", "zoom-recordings/1/2/ab/f.m4a", str(tmp_path / "audio.m4a"))]


def test_upload_writes_utf8_text_as_text_vtt() -> None:
    s3 = FakeS3()

    R2Store("bucket-a", s3).upload_vtt("zoom-recordings/1/2/ab/transcript.openai.vtt", "WEBVTT\n\nxin chào")

    assert s3.puts == [
        {
            "Bucket": "bucket-a",
            "Key": "zoom-recordings/1/2/ab/transcript.openai.vtt",
            "Body": "WEBVTT\n\nxin chào".encode(),
            "ContentType": "text/vtt; charset=utf-8",
        }
    ]


@pytest.mark.parametrize(("action", "code"), [("download", "r2_download_failed"), ("upload", "r2_upload_failed")])
def test_failures_carry_only_a_short_code_never_the_underlying_message(tmp_path: Path, action: str, code: str) -> None:
    store = R2Store("bucket-a", FakeS3(RuntimeError("AccessDenied key=secret-key-id https://acct.r2.example.test/bucket-a/obj")))

    with pytest.raises(R2Error) as caught:
        if action == "download":
            store.download("k", tmp_path / "x")
        else:
            store.upload_vtt("k", "WEBVTT")

    assert caught.value.code == code
    assert str(caught.value) == code
