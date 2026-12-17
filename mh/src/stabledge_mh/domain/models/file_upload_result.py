from dataclasses import dataclass


@dataclass(slots=True)
class FileUploadResult:
    """
    Normalized file metadata after a successful platform upload.

    :ivar id: gateway file UUID persisted in ``gateway_uploaded_file``.
    :ivar bytes: file size in bytes.
    :ivar filename: original filename.
    :ivar created_at: Unix timestamp (seconds) for creation time.
    :ivar object: constant ``file`` for OpenAI-shaped clients.
    :ivar mime_type: optional MIME type when the upstream returns it.
    :ivar storage_url: platform object storage URL for this file.
    """

    id: str
    bytes: int
    filename: str
    created_at: int
    object: str = "file"
    mime_type: str | None = None
    storage_url: str | None = None
