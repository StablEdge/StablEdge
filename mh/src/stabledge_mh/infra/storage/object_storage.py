from typing import Protocol

from stabledge_mh.domain.models.object_storage import StoredObject


class ObjectStorage(Protocol):
    async def put_object(
        self,
        *,
        object_key: str,
        content: bytes,
        content_type: str | None,
    ) -> StoredObject:
        """
        Upload bytes to object storage and return persisted object metadata.
        """
        ...
