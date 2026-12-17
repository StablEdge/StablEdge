"""DOCX Office tool — semantic ChangeSet via Rust Host + office-worker."""

from __future__ import annotations

import json

from app.config import config
from app.office_docx.approval import request_docx_approval
from app.office_docx.constants import ACTION_APPLY, ACTION_CREATE, ACTION_INSPECT
from app.office_docx.review_ops import DocxChangeSetError, normalize_docx_change_set, ops_requiring_approval
from app.office_docx.review_summary import compact_docx_inspect
from app.office_docx.schema import parse_change_set
from app.primitives.tools import tool
from app.runtime.context import current_thread_id
from app.security_proxy import RustSecurityProxy


def _proxy() -> RustSecurityProxy:
    return RustSecurityProxy(config.rust_security_url)


async def _apply(proxy: RustSecurityProxy, path: str, change_set_json: str, action_name: str, tid: str | None) -> str:
    try:
        change_set = normalize_docx_change_set(parse_change_set(change_set_json))
    except DocxChangeSetError as error:
        return f"office_docx error: {error}"
    ops = ops_requiring_approval(change_set)
    claim: dict[str, str] | None = None
    if ops:
        claim, message = await request_docx_approval(
            proxy, path=path, change_set=change_set, ops=ops, path_thread_id=tid
        )
        if claim is None:
            return message
    extra = {"approval": claim} if claim else {}
    result = await proxy.office_docx_apply(path, change_set, thread_id=tid, action_name=action_name, **extra)
    return json.dumps(result, ensure_ascii=False)


@tool
async def office_docx(
    action: str,
    path: str,
    action_name: str,
    change_set_json: str = "",
    title: str = "",
) -> str:
    """Local DOCX tool based on OOXML ChangeSets, applied deterministically by Host/office-worker.

    action:
    - inspect: read the Word layout model (page, paragraphs, tables, images) plus a clipped list of
      revisions[] / comments[] and reviewSummary counts.
    - apply_changes: apply a semantic ChangeSet (do not hand-write OOXML XML).
    - create_blank: create a valid blank DOCX file.

    action_name: short label shown to the user, in the user's language, up to 15 Chinese characters or 10 English words.

    change_set_json is required only for apply_changes. Example:
    {"doc_kind":"docx","ops":[{"kind":"docx_replace_paragraph_text",
    "paragraph_id":"p0","text":"New paragraph text"}]}

    Ops: docx_replace_paragraph_text (optional tracked:{} writes tracked changes), docx_accept_revision,
    docx_reject_revision, docx_accept_all_revisions, docx_reject_all_revisions, docx_add_comment,
    docx_reply_comment, docx_update_comment, docx_set_comment_done, docx_delete_comment. Field names are
    snake_case; camelCase names copied from inspect are accepted. Revision / comment author, date and initials
    are always set to the agent identity by the tool.

    Approval: a batch with docx_accept_all_revisions, docx_reject_all_revisions or docx_delete_comment registers
    a one-time ticket with the host and asks the user to approve that exact batch; only then is it saved.

    Returns: inspect returns the compacted layout model JSON; apply_changes / create_blank return
    {success, path, byte_size}. Boundaries: an invalid op returns "[OFFICE_OP_INVALID] ..." before anything is
    sent; a rejected / timed-out / unattended approval returns "Error: [OFFICE_OP_REQUIRES_APPROVAL] ..." and
    nothing is written; host errors return "office_docx error: ..."; nothing in a failed batch is written.
    """
    proxy = _proxy()
    tid = current_thread_id.get()
    try:
        if action == ACTION_INSPECT:
            result = await proxy.office_docx_inspect(path, thread_id=tid)
            return json.dumps(compact_docx_inspect(result), ensure_ascii=False)
        if action == ACTION_CREATE:
            result = await proxy.office_docx_create(
                path,
                title=title or None,
                thread_id=tid,
                action_name=action_name,
            )
            return json.dumps(result, ensure_ascii=False)
        if action == ACTION_APPLY:
            return await _apply(proxy, path, change_set_json, action_name, tid)
        return f"Unsupported office_docx action: {action}"
    except Exception as e:
        return f"office_docx error: {e}"
