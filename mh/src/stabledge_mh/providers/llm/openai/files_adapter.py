from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.retryable import RetryableProviderException
from stabledge_mh.domain.models.file_upload_result import FileUploadResult
from stabledge_mh.domain.models.provider_credential import ProviderCredential
from stabledge_mh.domain.models.relay_context import RelayContext
from stabledge_mh.providers.base import BaseFilesAdapter
from stabledge_mh.providers.llm.openai.client_factory import OpenAIClientFactory


class OpenAIFilesAdapter(BaseFilesAdapter):
    def __init__(self, client_factory: OpenAIClientFactory) -> None:
        self._client_factory = client_factory

    async def create_file(
        self,
        *,
        filename: str,
        content: bytes,
        content_type: str | None,
        purpose: str,
        relay_context: RelayContext,
        credential: ProviderCredential,
    ) -> FileUploadResult:
        client = self._client_factory.create(
            api_key=credential.api_key,
            timeout_seconds=relay_context.timeout_seconds,
            base_url=credential.base_url,
        )
        ct = content_type or "application/octet-stream"
        try:
            raw = await client.files_create(
                file=(filename, content, ct),
                purpose=purpose,
            )
        except Exception as exc:
            raise RetryableProviderException(
                message=f"openai files.create failed: {exc}",
                code=ErrorCodeEnum.PROVIDER_CALL_FAILED,
            ) from exc

        return FileUploadResult(
            id=str(raw.get("id") or ""),
            bytes=int(raw.get("bytes") or 0),
            filename=str(raw.get("filename") or filename),
            created_at=int(raw.get("created_at") or 0),
            object="file",
            mime_type=None,
        )
