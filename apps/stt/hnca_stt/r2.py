"""R2 (S3-compatible) bằng khoá riêng của dịch vụ: tải M4A và VTT Zoom về, ghi VTT đầu ra."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from .config import Config

VTT_CONTENT_TYPE = "text/vtt; charset=utf-8"


class R2Error(Exception):
    """Đọc hoặc ghi R2 lỗi. Chỉ mang mã ngắn."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


def _build_client(config: Config) -> Any:
    import boto3  # nạp muộn: test không cần dựng client thật
    from botocore.config import Config as BotoConfig

    return boto3.client(
        "s3",
        endpoint_url=config.r2_endpoint,
        aws_access_key_id=config.r2_access_key_id,
        aws_secret_access_key=config.r2_secret_access_key,
        region_name="auto",
        config=BotoConfig(signature_version="s3v4", retries={"max_attempts": 5, "mode": "standard"}),
    )


class R2Store:
    def __init__(self, bucket: str, client: Any) -> None:
        self._bucket = bucket
        self._client = client

    @classmethod
    def from_config(cls, config: Config) -> R2Store:
        return cls(config.r2_bucket, _build_client(config))

    def download(self, key: str, target: Path) -> None:
        try:
            self._client.download_file(self._bucket, key, str(target))
        except Exception as error:
            raise R2Error("r2_download_failed") from error

    def upload_vtt(self, key: str, text: str) -> None:
        try:
            self._client.put_object(Bucket=self._bucket, Key=key, Body=text.encode("utf-8"), ContentType=VTT_CONTENT_TYPE)
        except Exception as error:
            raise R2Error("r2_upload_failed") from error
