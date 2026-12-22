# Copyright 2026 The ATOM Authors
# SPDX-License-Identifier: MIT

"""Content-addressed storage for original files.

Bytes live on local disk under `<artifacts_dir>/blobs/ab/cd/<sha256>`, one copy
per distinct content, and each gets a `blobs` row. `storage_uri` records where,
as `local:<path under the store>`, so another backend (S3, MinIO) can be added
by giving it its own scheme without touching callers.
"""
import hashlib
import os
import re
import uuid
from pathlib import Path

from sqlalchemy.orm import Session

from app.core.config import settings
from app.models.knowledge_document import Blob

_SHA256 = re.compile(r"[0-9a-f]{64}")


def _root() -> Path:
    return Path(settings.artifacts_dir) / "blobs"


def _relative(sha256: str) -> str:
    # The hash is the only thing that becomes a path, so validating it is what
    # keeps every read and write inside the store.
    if not _SHA256.fullmatch(sha256):
        raise ValueError(f"not a sha256 hex digest: {sha256!r}")
    return f"{sha256[:2]}/{sha256[2:4]}/{sha256}"


def put(db: Session, data: bytes, mime: str | None = None) -> str:
    """Store `data` (once per distinct content) and return its sha256. Flushes, does not commit."""
    sha256 = hashlib.sha256(data).hexdigest()
    relative = _relative(sha256)
    path = _root() / relative
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(f".{sha256}.{uuid.uuid4().hex}.tmp")
        tmp.write_bytes(data)
        os.replace(tmp, path)
    if db.get(Blob, sha256) is None:
        db.add(Blob(sha256=sha256, size_bytes=len(data), mime=mime, storage_uri=f"local:{relative}"))
        db.flush()
    return sha256


def read(sha256: str) -> bytes:
    """Return the stored bytes. Raises FileNotFoundError if absent."""
    return (_root() / _relative(sha256)).read_bytes()
