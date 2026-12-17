"""Agent 提问进问题表（宿主 ``thread_question::routes``）。

调用对话由调用方按当前轮填 ``from_thread_id``（``current_thread_id``），出处填 ``turn_id``
（``current_turn_id``，取不到可省略）；模型传不进来。业务拒绝以 ``{ok: false, error}`` 返回，
不抛异常；只有鉴权失败、网关故障才抛（同 ``peer_create``）。
"""

from __future__ import annotations

from typing import Any

from .routes import (
    _ROUTE_QUESTION_ASK,
    _ROUTE_QUESTION_CARD_ANSWERED,
    _ROUTE_QUESTION_CARD_MIRROR,
    _ROUTE_QUESTION_LIST,
    _ROUTE_QUESTION_RESOLVE,
)

_QUESTION_TIMEOUT_SECONDS = 15.0


def _dict(data: Any) -> dict[str, Any]:
    return dict(data) if isinstance(data, dict) else {}


class QuestionMixin:
    async def question_ask(self, payload: dict[str, Any]) -> dict[str, Any]:
        """记一个问题；成功 ``{ok: true, recorded: true, id, no, master_thread_id}``。

        带 ``via_card_id``（ask_user 提问卡镜像）时遇到限流返回 ``{ok: true, recorded: false, code, message}``，
        卡片照常弹。
        """
        return _dict(await self._post_json(_ROUTE_QUESTION_ASK, payload, _QUESTION_TIMEOUT_SECONDS))

    async def question_list(self, payload: dict[str, Any]) -> dict[str, Any]:
        """本组问题；成功 ``{ok: true, master_thread_id, questions: [...]}``。"""
        return _dict(await self._post_json(_ROUTE_QUESTION_LIST, payload, _QUESTION_TIMEOUT_SECONDS))

    async def question_resolve(self, payload: dict[str, Any]) -> dict[str, Any]:
        """关掉本对话 Agent 提的未送达问题；成功 ``{ok: true, id, no, status: "void"}``。"""
        return _dict(await self._post_json(_ROUTE_QUESTION_RESOLVE, payload, _QUESTION_TIMEOUT_SECONDS))

    async def question_card_answered(self, payload: dict[str, Any]) -> dict[str, Any]:
        """提问卡上作答后调用；对应记录记为已送达。成功 ``{ok: true, ids: [...]}``，没有记录时 ``ids`` 为空。"""
        return _dict(await self._post_json(_ROUTE_QUESTION_CARD_ANSWERED, payload, _QUESTION_TIMEOUT_SECONDS))

    async def question_card_mirror(self, payload: dict[str, Any]) -> dict[str, Any]:
        """对话卡片（确认 / 凭据 / 密钥 / 登录态 / 转发）的只读镜像快照；宿主入队即回
        ``{ok: true, queued}``，取值不合规时 ``{ok: false, error}``。调用方自己再限时。"""
        return _dict(await self._post_json(_ROUTE_QUESTION_CARD_MIRROR, payload, _QUESTION_TIMEOUT_SECONDS))
