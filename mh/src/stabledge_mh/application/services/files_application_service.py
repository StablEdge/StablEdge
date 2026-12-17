from datetime import datetime, timezone
from pathlib import PurePath
from uuid import uuid4

from stabledge_mh.application.commands.files_create_command import FilesCreateCommand
from stabledge_mh.domain.models.file_upload_result import FileUploadResult
from stabledge_mh.infra.logging.logger import get_logger
from stabledge_mh.infra.storage.object_storage import ObjectStorage
from stabledge_mh.repo.gateway_uploaded_file_repository import (
    GatewayUploadedFileCreate,
    GatewayUploadedFileRepository,
)

logger = get_logger("model_hub.files")


class FilesApplicationService:
    def __init__(
        self,
        object_storage: ObjectStorage,
        uploaded_file_repository: GatewayUploadedFileRepository,
        object_key_prefix: str = "gateway-uploads",
    ) -> None:
        self._object_storage = object_storage
        self._uploaded_file_repository = uploaded_file_repository
        self._object_key_prefix = object_key_prefix.strip().strip("/") or "gateway-uploads"

    async def create(self, command: FilesCreateCommand) -> FileUploadResult:
        file_uuid = str(uuid4())
        object_key = _build_object_key(self._object_key_prefix, file_uuid, command.filename)

        logger.info(
            "platform file upload start file_uuid=%s object_key=%s trace_id=%s request_id=%s",
            file_uuid,
            object_key,
            command.trace_id,
            command.request_id,
        )
        stored = await self._object_storage.put_object(
            object_key=object_key,
            content=command.content,
            content_type=command.content_type,
        )
        record = await self._uploaded_file_repository.create(
            GatewayUploadedFileCreate(
                uuid=file_uuid,
                request_id=command.request_id,
                trace_id=command.trace_id,
                storage_url=stored.storage_url,
                filename=command.filename,
                file_bytes=len(command.content),
                content_type=command.content_type,
                extra_config={
                    "bucket": stored.bucket,
                    "object_key": stored.object_key,
                    "etag": stored.etag,
                    "oss_request_id": stored.request_id,
                },
            )
        )
        logger.info(
            "platform file upload success file_uuid=%s trace_id=%s request_id=%s",
            record.uuid,
            command.trace_id,
            command.request_id,
        )
        return FileUploadResult(
            id=record.uuid,
            bytes=record.file_bytes,
            filename=record.filename,
            created_at=int(datetime.now(tz=timezone.utc).timestamp()),
            object="file",
            mime_type=record.content_type,
            storage_url=record.storage_url,
        )


def _build_object_key(prefix: str, file_uuid: str, filename: str) -> str:
    today = datetime.now(tz=timezone.utc).strftime("%Y/%m/%d")
    clean_name = PurePath(filename or "upload").name or "upload"
    return f"{prefix}/{today}/{file_uuid}/{clean_name}"
