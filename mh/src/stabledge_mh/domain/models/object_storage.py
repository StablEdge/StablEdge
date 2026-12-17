from dataclasses import dataclass


@dataclass(slots=True)
class StoredObject:
    """
    Metadata returned after uploading bytes to platform object storage.

    :ivar storage_url: externally usable object URL.
    :ivar bucket: storage bucket name.
    :ivar object_key: object key within the bucket.
    :ivar etag: optional checksum-like identifier returned by OSS.
    :ivar request_id: optional request id returned by OSS.
    """

    storage_url: str
    bucket: str
    object_key: str
    etag: str | None = None
    request_id: str | None = None
