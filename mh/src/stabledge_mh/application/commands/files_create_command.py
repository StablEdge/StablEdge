from dataclasses import dataclass


@dataclass(slots=True)
class FilesCreateCommand:
    """
    Application command for uploading a file to platform object storage.

    :ivar trace_id: distributed trace identifier.
    :ivar request_id: per-request identifier.
    :ivar filename: original upload filename.
    :ivar content: raw file bytes.
    :ivar content_type: optional MIME type from the client upload.
    """

    trace_id: str
    request_id: str
    filename: str
    content: bytes
    content_type: str | None
