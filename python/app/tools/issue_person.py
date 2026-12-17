"""``issue action=lookup_person(source, query)``（0.4.7 P7，方案 §6.3）：按来源查人。

转调宿主 ``/secure/issue/person/lookup``（按来源查平台表交给适配器）；回给模型 JSON
``{"ok": true, "people": [{display_name, department?, actor_ref}], "note"}``，最多 10 条，手机号、邮箱等
多余字段在这里再滤一遍。结果不进 head、不落库。

fail-closed：远端渠道、无人值守、任务画布（没有在场的本人）在 sidecar 直接拒；外部任务的会话由宿主拒。
两者都回 ``ISSUE_AGENT_INBOX_DENIED``；来源不支持查人时原样回宿主的 ``ISSUE_PERSON_LOOKUP_UNSUPPORTED``。
"""

from __future__ import annotations

import json
import logging
from collections.abc import Mapping
from typing import Any

from app.config import config
from app.security_proxy.compat import loopback_client
from app.tools.issue_inbox_actions import _error, _host_message, host_code, present_user
from app.tools.issue_inbox_constants import (
    ACTOR_REF_EXTERNAL_ID,
    ACTOR_REF_FIELDS,
    ACTOR_REF_ID_TYPE,
    ISSUE_ACTION_ARGUMENT_INVALID,
    ISSUE_ACTION_HOST_UNAVAILABLE,
    ISSUE_AGENT_INBOX_DENIED,
    ISSUE_PERSON_LOOKUP_ROUTE,
    MSG_PERSON_LOOKUP_DENIED,
    MSG_PERSON_QUERY_INVALID,
    PERSON_FIELD_ACTOR_REF,
    PERSON_FIELD_DEPARTMENT,
    PERSON_FIELD_DISPLAY_NAME,
    PERSON_LOOKUP_MAX,
    PERSON_LOOKUP_TIMEOUT_SECONDS,
    PERSON_QUERY_MAX_CHARS,
    PERSON_UNTRUSTED_NOTE,
)

logger = logging.getLogger(__name__)

MSG_HOST_UNAVAILABLE = "任务服务暂时不可用。"


class PersonHostError(RuntimeError):
    """宿主拒绝；文本是宿主的错误信息（含错误码）。"""


async def call_person_lookup(thread_id: str, source: str, query: str) -> dict[str, Any]:
    body = {"thread_id": thread_id, "source": source, "query": query}
    async with loopback_client() as client:
        resp = await client.post(
            f"{config.rust_security_url.rstrip('/')}{ISSUE_PERSON_LOOKUP_ROUTE}",
            json=body,
            timeout=PERSON_LOOKUP_TIMEOUT_SECONDS,
        )
    if resp.is_error:
        raise PersonHostError(_host_message(resp.text) or f"HTTP {resp.status_code}")
    data = resp.json()
    return dict(data) if isinstance(data, dict) else {}


def _text(value: Any) -> str:
    return value.strip() if isinstance(value, str) else ""


def _actor_ref(value: Any) -> dict[str, str] | None:
    if not isinstance(value, Mapping):
        return None
    ref = {field: _text(value.get(field)) for field in ACTOR_REF_FIELDS}
    ref[ACTOR_REF_ID_TYPE] = ref[ACTOR_REF_ID_TYPE].lower()
    return ref if ref[ACTOR_REF_EXTERNAL_ID] else None


def clean_people(raw: Any) -> list[dict[str, Any]]:
    """只留 ``display_name`` / ``department`` / ``actor_ref``，丢掉缺名字或外部 id 的条目，最多 10 条。"""
    people: list[dict[str, Any]] = []
    for entry in raw if isinstance(raw, list) else []:
        if len(people) >= PERSON_LOOKUP_MAX:
            break
        if not isinstance(entry, Mapping):
            continue
        name = _text(entry.get(PERSON_FIELD_DISPLAY_NAME))
        ref = _actor_ref(entry.get(PERSON_FIELD_ACTOR_REF))
        if not name or ref is None:
            continue
        person: dict[str, Any] = {PERSON_FIELD_DISPLAY_NAME: name}
        department = _text(entry.get(PERSON_FIELD_DEPARTMENT))
        if department:
            person[PERSON_FIELD_DEPARTMENT] = department
        person[PERSON_FIELD_ACTOR_REF] = ref
        people.append(person)
    return people


async def run_lookup_person(thread_id: str, fields: Mapping[str, Any], run_config: Any) -> str:
    """``lookup_person`` 的执行入口；``fields`` 是工具入参（``_IssueInput``）。"""
    if not present_user(run_config):
        return _error(ISSUE_AGENT_INBOX_DENIED, MSG_PERSON_LOOKUP_DENIED)
    source = _text(fields.get("source"))
    query = _text(fields.get("query"))
    if not source or not query or len(query) > PERSON_QUERY_MAX_CHARS:
        return _error(ISSUE_ACTION_ARGUMENT_INVALID, MSG_PERSON_QUERY_INVALID)
    try:
        data = await call_person_lookup(thread_id, source, query)
    except PersonHostError as error:
        message = str(error)
        return _error(host_code(message) or ISSUE_ACTION_HOST_UNAVAILABLE, message)
    except Exception as error:
        logger.warning("issue lookup_person failed: %s", type(error).__name__)
        return _error(ISSUE_ACTION_HOST_UNAVAILABLE, MSG_HOST_UNAVAILABLE)
    people = clean_people(data.get("people"))
    return json.dumps({"ok": True, "people": people, "note": PERSON_UNTRUSTED_NOTE}, ensure_ascii=False)
