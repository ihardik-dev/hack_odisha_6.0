"""Neon Object Storage (S3-compatible) client for voice recordings and evidence files."""

import os
from functools import lru_cache

import boto3
from botocore.config import Config
from botocore.exceptions import ClientError


def _env(name: str) -> str:
    return os.getenv(name, "").strip().strip('"').strip("'")


def storage_enabled() -> bool:
    """Return True when S3 object storage is configured."""
    if os.getenv("SCOPEDIFF_DISABLE_PERSISTENCE") == "1":
        return False
    return bool(
        _env("AWS_ENDPOINT_URL_S3")
        and _env("AWS_ACCESS_KEY_ID")
        and _env("AWS_SECRET_ACCESS_KEY")
        and _env("S3_BUCKET")
    )


@lru_cache(maxsize=4)
def _client_for(endpoint: str, access_key: str, secret_key: str, region: str):
    return boto3.client(
        "s3",
        endpoint_url=endpoint,
        aws_access_key_id=access_key,
        aws_secret_access_key=secret_key,
        region_name=region,
        config=Config(
            connect_timeout=10,
            read_timeout=30,
            signature_version="s3v4",
            s3={"addressing_style": "path"},
        ),
    )


def _s3_client():
    return _client_for(
        _env("AWS_ENDPOINT_URL_S3"),
        _env("AWS_ACCESS_KEY_ID"),
        _env("AWS_SECRET_ACCESS_KEY"),
        _env("AWS_REGION") or "ap-southeast-1",
    )


def upload_audio(note_id: str, data: bytes) -> str:
    """Upload normalized WAV audio to Neon Object Storage and return the object key."""
    key = f"notes/{note_id}.wav"
    _s3_client().put_object(
        Bucket=_env("S3_BUCKET"),
        Key=key,
        Body=data,
        ContentType="audio/wav",
    )
    return key


def download_audio(key: str) -> bytes | None:
    """Download WAV audio bytes from Neon Object Storage, or None if missing."""
    try:
        response = _s3_client().get_object(Bucket=_env("S3_BUCKET"), Key=key)
        return response["Body"].read()
    except ClientError as exc:
        code = exc.response.get("Error", {}).get("Code", "")
        if code in {"NoSuchKey", "404", "NotFound"}:
            return None
        raise


def delete_object(key: str) -> None:
    """Delete an object from Neon Object Storage."""
    _s3_client().delete_object(Bucket=_env("S3_BUCKET"), Key=key)
