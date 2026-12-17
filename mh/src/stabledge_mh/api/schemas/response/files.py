from pydantic import BaseModel


class FileUploadResponse(BaseModel):
    """
    Platform file object metadata.
    """

    trace_id: str
    request_id: str
    id: str
    bytes: int
    filename: str
    created_at: int
    object: str = "file"
    mime_type: str | None = None
    storage_url: str | None = None
