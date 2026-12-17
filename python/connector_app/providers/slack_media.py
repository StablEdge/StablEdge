"""Slack files: inbound ``files`` on a message, outbound via the external upload flow.

Inbound files are private: ``url_private_download`` only answers with the bot token in the
``Authorization`` header (``files:read``). Without it Slack returns its HTML login page with
a 200, so the response is sanity-checked rather than trusted by status alone.

Outbound uses the two-step flow Slack requires since ``files.upload`` was retired:
``files.getUploadURLExternal`` → POST the bytes to the returned URL →
``files.completeUploadExternal`` with the channel (and thread) to share into.
"""

from connector_app.providers import slack_api
from connector_app.providers.base import AttachmentRef, OutboundAttachment
from connector_app.transport import ConnectorTransport

#: Inbound attachments per message; matches the Host's own per-event ceiling.
MAX_REFS = 4
HTML_MIME = "text/html"
IMAGE_MIME_PREFIX = "image/"
ATTACHMENT_ID_MAX = 128


def message_body(event: dict[str, object], text: str) -> dict[str, object]:
    """Text plus attachment refs, in the Host's text / image / file shape."""
    refs = refs_from_event(event)
    if not refs:
        return {"type": "text", "text": text}
    kind = "image" if all(ref.mime_type.startswith(IMAGE_MIME_PREFIX) for ref in refs) else "file"
    return {
        "type": kind,
        "text": text,
        "attachments": [
            {"attachment_id": ref.attachment_id, "name": ref.name, "mime_type": ref.mime_type} for ref in refs
        ],
        "refs": refs,
    }


def refs_from_event(event: dict[str, object]) -> list[AttachmentRef]:
    files = event.get("files")
    if not isinstance(files, list):
        return []
    refs: list[AttachmentRef] = []
    for item in files[:MAX_REFS]:
        if not isinstance(item, dict):
            continue
        file_id, url = item.get("id"), item.get("url_private_download") or item.get("url_private")
        if not isinstance(file_id, str) or not isinstance(url, str) or not url.startswith("https://"):
            continue
        name, mime = item.get("name"), item.get("mimetype")
        refs.append(
            AttachmentRef(
                # Deterministic, so a redelivered event maps onto the same assembly slot.
                attachment_id=f"slack-{file_id}"[:ATTACHMENT_ID_MAX],
                handle={"url": url},
                name=name if isinstance(name, str) else file_id,
                mime_type=mime if isinstance(mime, str) else "",
            )
        )
    return refs


async def download(transport: ConnectorTransport, bot_token: str, ref: AttachmentRef) -> bytes:
    url = ref.handle.get("url", "")
    if not url:
        raise slack_api.SlackApiError(slack_api.DOWNLOAD_FAILED)
    response = await transport.download(endpoint=url, headers={"authorization": f"Bearer {bot_token}"})
    content_type = response.headers.get("content-type", "")
    if not (200 <= response.status < 300) or not response.data or content_type.startswith(HTML_MIME):
        # An HTML body is Slack's login page: the token lacks `files:read`.
        raise slack_api.SlackApiError(slack_api.DOWNLOAD_FAILED)
    return response.data


async def upload(
    transport: ConnectorTransport,
    bot_token: str,
    attachment: OutboundAttachment,
    *,
    channel: str,
    thread_ts: str | None,
) -> None:
    """External upload, shared into ``channel`` (and ``thread_ts``). Raises on any failure."""
    try:
        ticket = await slack_api.call(
            transport,
            bot_token,
            slack_api.METHOD_UPLOAD_URL,
            query={"filename": attachment.name, "length": str(len(attachment.data))},
        )
    except slack_api.SlackApiError as error:
        raise _as_upload_failure(error) from error
    upload_url, file_id = ticket.get("upload_url"), ticket.get("file_id")
    if not isinstance(upload_url, str) or not isinstance(file_id, str):
        raise slack_api.SlackApiError(slack_api.UPLOAD_FAILED)
    posted = await transport.post_bytes(
        endpoint=upload_url,
        headers={"content-type": attachment.mime_type or "application/octet-stream"},
        data=attachment.data,
    )
    if not (200 <= posted.status < 300):
        raise slack_api.SlackApiError(slack_api.UPLOAD_FAILED, detail=f"http_{posted.status}")
    body: dict[str, object] = {"files": [{"id": file_id, "title": attachment.name}], "channel_id": channel}
    if thread_ts:
        body["thread_ts"] = thread_ts
    try:
        await slack_api.call(transport, bot_token, slack_api.METHOD_UPLOAD_COMPLETE, body)
    except slack_api.SlackApiError as error:
        raise _as_upload_failure(error) from error


def _as_upload_failure(error: slack_api.SlackApiError) -> slack_api.SlackApiError:
    """Credential and rate-limit failures keep their code; everything else is an upload refusal."""
    if str(error) in (slack_api.AUTH_FAILED, slack_api.RATE_LIMITED):
        return error
    return slack_api.SlackApiError(slack_api.UPLOAD_FAILED, retryable=error.retryable, detail=error.detail)
