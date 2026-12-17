from dataclasses import dataclass, field
from typing import Any, Protocol


@dataclass(slots=True)
class GatewayUploadedFileCreate:
    uuid: str
    request_id: str
    trace_id: str
    storage_url: str
    filename: str
    file_bytes: int
    content_type: str | None
    user_uuid: str | None = None
    company_uuid: str | None = None
    extra_config: dict[str, Any] = field(default_factory=dict)
    creator: str | None = None
    modifier: str | None = None


@dataclass(slots=True)
class GatewayUploadedFileRecord:
    uuid: str
    storage_url: str
    filename: str
    file_bytes: int
    content_type: str | None
    extra_config: dict[str, Any]


class GatewayUploadedFileRepository(Protocol):
    async def create(self, record: GatewayUploadedFileCreate) -> GatewayUploadedFileRecord:
        """
        Persist metadata for a file uploaded to platform object storage.

        :param record: metadata to insert.
        :return: persisted projection for API response construction.
        """
        ...
