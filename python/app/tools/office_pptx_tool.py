"""PPTX Office tool — semantic ChangeSet via Rust Host + office-worker."""

from __future__ import annotations

import json
from typing import Any

from app.config import config
from app.primitives.tools import tool
from app.runtime.context import current_thread_id
from app.security_proxy import RustSecurityProxy

ACTION_INSPECT = "inspect"
ACTION_APPLY = "apply_changes"
ACTION_CREATE = "create_blank"


def _proxy() -> RustSecurityProxy:
    return RustSecurityProxy(config.rust_security_url)


def _parse_change_set(raw: str) -> dict[str, Any]:
    parsed = json.loads(raw)
    if not isinstance(parsed, dict):
        raise ValueError("change_set_json must decode to an object")
    return parsed


@tool
async def office_pptx(
    action: str,
    path: str,
    action_name: str,
    change_set_json: str = "",
    title: str = "",
) -> str:
    """Local PPTX tool based on OOXML ChangeSets, applied deterministically by Host/office-worker.

    action:
    - inspect: read a summary of the slides' text structure.
    - apply_changes: apply a semantic ChangeSet (do not hand-write OOXML XML).
    - create_blank: create a valid blank PPTX file.

    action_name: short label shown to the user, in the user's language, up to 15 Chinese characters or 10 English words.

    change_set_json is required only for apply_changes. Example:
    {"doc_kind":"pptx","ops":[{"kind":"pptx_replace_paragraph_text","slide_index":0,
    "shape_id":"2","paragraph_id":"2-p0","text":"New title"}]}

    All ids come from inspect's slides[].shapes[] (shape_id / paragraphs[].paragraph_id /
    runs[].run_id); table paragraph ids look like "7-r0c1-p0". Available ops:
    - pptx_replace_paragraph_text {slide_index, shape_id, paragraph_id, text}: keeps formatting per run.
    - pptx_replace_text {slide_index, shape_id, text}: the whole text box, split into paragraphs at newlines.
    - pptx_set_paragraph_style {slide_index, shape_id, paragraph_id, align}: l/ctr/r/just.
    - pptx_set_run_style {slide_index, shape_id, paragraph_id, run_id, bold?, italic?,
      underline?, font_family?, font_size_hpt? (hundredths of a point, e.g. 2400), color_hex?}.
    - pptx_set_shape_style {slide_index, shape_id, the same character fields as above, align?}: the whole text box.

    Comments: inspect lists each slide's comments[] ({comment_id, parent_id, author, date, text,
    resolved, x_emu, y_emu, anchor_shape_id}; replies carry parent_id) and the file's comment_format
    (none / legacy / modern / mixed). New comments follow the file's existing format. Use author
    "StablEdge Agent" when writing comments for yourself.
    - pptx_add_comment {slide_index, author, text, shape_id? | x_emu?+y_emu?, date?}: placed at the
      shape's top-left corner, or at x_emu/y_emu (EMU from the slide's top-left), else the slide's corner.
    - pptx_reply_comment {slide_index, parent_id, author, text, date?}.
    - pptx_update_comment {slide_index, comment_id, text}.
    - pptx_set_comment_done {slide_index, comment_id, done}: modern comments only; legacy files
      return OFFICE_OP_UNSUPPORTED.
    - pptx_delete_comment needs the user's approval: you cannot apply it, the whole batch is rejected
      with OFFICE_OP_REQUIRES_APPROVAL. Ask the user to delete it in the editor instead.
    Limits: any id that cannot be located returns OFFICE_TARGET_NOT_FOUND and an unsupported op returns OFFICE_OP_UNSUPPORTED;
    nothing in the batch is written. You cannot add/remove slides or insert images or tables.

    Returns: inspect returns the structure JSON; apply_changes / create_blank return {success, path, byte_size};
    on failure returns "office_pptx error: ...".
    """
    proxy = _proxy()
    tid = current_thread_id.get()
    try:
        if action == ACTION_INSPECT:
            result = await proxy.office_pptx_inspect(path, thread_id=tid)
            return json.dumps(result, ensure_ascii=False)
        if action == ACTION_CREATE:
            result = await proxy.office_pptx_create(
                path,
                title=title or None,
                thread_id=tid,
                action_name=action_name,
            )
            return json.dumps(result, ensure_ascii=False)
        if action == ACTION_APPLY:
            change_set = _parse_change_set(change_set_json)
            result = await proxy.office_pptx_apply(
                path,
                change_set,
                thread_id=tid,
                action_name=action_name,
            )
            return json.dumps(result, ensure_ascii=False)
        return f"Unsupported office_pptx action: {action}"
    except Exception as e:
        return f"office_pptx error: {e}"
