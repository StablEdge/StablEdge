from fastapi import APIRouter, Depends, File, Request, UploadFile

from stabledge_mh.api.dependencies import get_files_application_service
from stabledge_mh.api.schemas.response.files import FileUploadResponse
from stabledge_mh.application.commands.files_create_command import FilesCreateCommand
from stabledge_mh.application.services.files_application_service import FilesApplicationService
from stabledge_mh.infra.logging.trace import new_request_id, new_trace_id

router = APIRouter(tags=["files"])


@router.post("/files", response_model=FileUploadResponse)
async def upload_file(
    http_request: Request,
    file: UploadFile = File(...),
    app_service: FilesApplicationService = Depends(get_files_application_service),
) -> FileUploadResponse:
    """
    Upload a file to platform object storage and persist gateway file metadata.

    The returned ``id`` is the gateway file UUID persisted in ``gateway_uploaded_file``.
    """
    trace_id = getattr(http_request.state, "trace_id", None) or new_trace_id()
    request_id = getattr(http_request.state, "request_id", None) or new_request_id()

    content = await file.read()
    filename = file.filename or "upload"

    command = FilesCreateCommand(
        trace_id=trace_id,
        request_id=request_id,
        filename=filename,
        content=content,
        content_type=file.content_type,
    )

    result = await app_service.create(command)
    return FileUploadResponse(
        trace_id=trace_id,
        request_id=request_id,
        id=result.id,
        bytes=result.bytes,
        filename=result.filename,
        created_at=result.created_at,
        object=result.object,
        mime_type=result.mime_type,
        storage_url=result.storage_url,
    )
