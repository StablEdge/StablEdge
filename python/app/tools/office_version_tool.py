from __future__ import annotations

import json
from typing import Literal

from app.config import config
from app.primitives.tools import tool
from app.runtime.context import current_thread_id
from app.security_proxy import RustSecurityProxy

ACTION_CHECKPOINT = "checkpoint"
ACTION_LIST = "list"
ACTION_RESTORE = "restore"
OFFICE_VERSION_TOOL_NAME = "office_version"


def _proxy() -> RustSecurityProxy:
    return RustSecurityProxy(config.rust_security_url)


@tool
async def office_version(
    action: Literal["checkpoint", "list", "restore"],
    path: str,
    action_name: str,
    version_id: str = "",
) -> str:
    """Manage Word/Excel/PPT file versions.

    action:
    - checkpoint: create a restorable version point for the Office file.
    - list: list this Office file's version history in the current chat.
    - restore: restore the Office file to the given version_id.

    path: target .docx/.xlsx/.pptx file path, absolute or workspace-relative.
    action_name: short label shown to the user, in the user's language, up to 15 Chinese characters or 10 English words.
    version_id: required for restore; comes from the list result.
    """
    tid = current_thread_id.get() or ""
    if not tid:
        return "office_version error: missing thread context"
    proxy = _proxy()
    try:
        if action == ACTION_CHECKPOINT:
            result = await proxy.office_version_record(
                path=path,
                thread_id=tid,
                tool_name=OFFICE_VERSION_TOOL_NAME,
                action_name=action_name,
            )
            return json.dumps(result, ensure_ascii=False)
        if action == ACTION_LIST:
            result = await proxy.office_version_list(path, tid)
            return json.dumps(result, ensure_ascii=False)
        if action == ACTION_RESTORE:
            if not version_id:
                return "office_version error: version_id is required for restore"
            result = await proxy.office_version_restore(path, tid, version_id)
            return json.dumps(result, ensure_ascii=False)
        return f"Unsupported office_version action: {action}"
    except Exception as e:
        return f"office_version error: {e}"
