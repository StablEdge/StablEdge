from datetime import datetime

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.retryable import RetryableProviderException
from stabledge_mh.domain.models.file_upload_result import FileUploadResult
from stabledge_mh.domain.models.provider_credential import ProviderCredential
from stabledge_mh.domain.models.relay_context import RelayContext
from stabledge_mh.providers.base import BaseFilesAdapter
from stabledge_mh.providers.llm.anthropic.client_factory import AnthropicClientFactory


def _coerce_created_at_ts(value: object) -> int:
    """
    Convert OpenAPI ``created_at`` (unix int or ISO string) to seconds since epoch.

    :param value: raw value from a parsed SDK or JSON body.
    :return: non-negative integer timestamp when parsable, otherwise ``0``.
    """
    if isinstance(value, int):
        return value
    if isinstance(value, datetime):
        return int(value.timestamp())
    if isinstance(value, str) and value.strip():
        try:
            normalized = value.replace("Z", "+00:00")
            dt = datetime.fromisoformat(normalized)
            return int(dt.timestamp())
        except ValueError:
            return 0
    return 0


class AnthropicFilesAdapter(BaseFilesAdapter):
    def __init__(self, client_factory: AnthropicClientFactory) -> None:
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
            auth_style=credential.anthropic_api_auth,
        )
        ct = content_type or "application/octet-stream"
        try:
            raw = await client.files_upload(
                file=(filename, content, ct),
            )
        except Exception as exc:
            raise RetryableProviderException(
                message=f"anthropic beta.files.upload failed: {exc}",
                code=ErrorCodeEnum.PROVIDER_CALL_FAILED,
            ) from exc

        return FileUploadResult(
            id=str(raw.get("id") or ""),
            bytes=int(raw.get("size_bytes") or 0),
            filename=str(raw.get("filename") or filename),
            created_at=_coerce_created_at_ts(raw.get("created_at")),
            object="file",
            mime_type=str(raw["mime_type"]) if raw.get("mime_type") else None,
        )
