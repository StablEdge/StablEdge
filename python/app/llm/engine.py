"""LLM Engine — provides LangChain ChatModel instances via desktopAgentBackend proxy.

All LLM calls are delegated to the server-side desktopAgentBackend service.
The sidecar never holds provider API keys; it only needs the backend URL + JWT.
"""

from __future__ import annotations

import logging
import time
from typing import Any

import httpx

from app.credentials import try_remote_dab_context
from app.llm.cloud_http import cloud_client
from app.llm.constants import (
    PROFILE_FAILURE_CONNECT,
    PROFILE_FAILURE_HTTP_STATUS,
    PROFILE_FAILURE_INVALID_RESPONSE,
    PROFILE_FAILURE_NO_CREDENTIALS,
    PROFILE_FAILURE_OTHER,
    PROFILE_FAILURE_TIMEOUT,
    PROFILE_STALE_MAX_AGE_SECONDS,
)
from app.llm.model_catalog import local_model_profile
from app.llm.model_key import require_concrete_model_key
from app.primitives.chat_model import BaseChatModel
from app.security_proxy import RustSecurityProxy

logger = logging.getLogger(__name__)

_PROFILE_CACHE_TTL = 120  # seconds

#: 企业模板不可用（未配置、DAB 未升级到新契约、响应不合契约）时的退避时长。
#: 没有它，prompt 构建每轮都会在 LLM 调用前阻塞式重打一次 DAB。
_PROMPT_ABSENT_TTL = 300
#: 契约 §8 的错误退避口径：配置类错误不重试，限流/不可用短退避。401 不入表，
#: Host 推入新凭据后下一轮立即重试。
_PROMPT_ERROR_BACKOFF: dict[int, int] = {400: 300, 403: 300, 404: 300, 429: 60, 503: 60}
#: 契约 §4.1：content 去除首尾空白后最多 32 KiB。
_PROMPT_CONTENT_MAX_BYTES = 32 * 1024
_PROMPT_SCHEMA_VERSION = 1


def _parse_enterprise_template(data: Any, etag: str, now: int) -> dict[str, Any] | None:
    """把 prompt-v1 响应体解析为缓存条目；不合契约一律返回 None（回退 built-in）。

    只认新形状 `{schema_version, template}`。旧 DAB 的 `{prompt:...}` 是没有企业
    隔离的全局记录，不能当作四条管线的企业模板——那会让任意一条全局记录漏进
    所有租户（契约 §4.2）。旧数据只经 `get_agent_system_prompt` 的显式
    `agent/role` 回退使用。
    """
    if not isinstance(data, dict) or "template" not in data:
        return None
    if data.get("schema_version") != _PROMPT_SCHEMA_VERSION:
        return None
    raw = data.get("template")
    if not isinstance(raw, dict):
        return None
    content = raw.get("content")
    if not isinstance(content, str):
        return None
    content = content.strip()
    if not content or len(content.encode("utf-8")) > _PROMPT_CONTENT_MAX_BYTES:
        return None
    try:
        expires_at = int(raw["expires_at"])
    except (KeyError, TypeError, ValueError):
        return None
    if expires_at <= now:
        return None
    return {
        "content": content,
        "revision": str(raw.get("revision") or ""),
        "etag": etag or str(raw.get("etag") or ""),
        "expires_at": expires_at,
    }


def _profile_failure_category(exc: Exception) -> str:
    """异常归类为日志用的原因类别；不回显异常原文，httpx 异常文本里带完整 URL。"""
    if isinstance(exc, httpx.TimeoutException):
        return PROFILE_FAILURE_TIMEOUT
    if isinstance(exc, httpx.TransportError):
        return PROFILE_FAILURE_CONNECT
    if isinstance(exc, ValueError):
        return PROFILE_FAILURE_INVALID_RESPONSE
    return PROFILE_FAILURE_OTHER


class LLMEngine:
    """Multi-model LLM engine backed by desktopAgentBackend."""

    def __init__(self, proxy: RustSecurityProxy):
        self.proxy = proxy
        self._model_cache: dict[str, BaseChatModel] = {}
        self._profile_cache: dict[str, tuple[float, Any]] = {}
        # 与 TTL 缓存分开存：TTL 过期会删掉 `_profile_cache` 条目，而拉取失败时
        # 仍需要上次成功的画像兜底。值为 (成功时刻 monotonic, 画像)。
        self._profile_last_good: dict[str, tuple[float, dict[str, Any]]] = {}
        self._profile_stale_keys: set[str] = set()
        self._prompt_template_cache: dict[str, dict[str, Any]] = {}
        self._prompt_backoff_until: dict[str, int] = {}

    async def get_model(self, model_id: str) -> BaseChatModel:
        model_id = require_concrete_model_key(model_id)

        if model_id in self._model_cache:
            return self._model_cache[model_id]

        from app.llm.backend_proxy_model import BackendProxyChatModel

        # 模型实例不再冻结 URL/token：凭据由 `BackendProxyChatModel` 在每次 DAB
        # 请求前经租约取得，因此缓存实例跨凭据轮转仍然有效。
        model = BackendProxyChatModel(model_key=model_id)
        self._model_cache[model_id] = model
        return model

    def _get_cached(self, key: str) -> Any | None:
        entry = self._profile_cache.get(key)
        if entry is None:
            return None
        ts, value = entry
        if time.monotonic() - ts > _PROFILE_CACHE_TTL:
            del self._profile_cache[key]
            return None
        return value

    def _set_cached(self, key: str, value: Any) -> None:
        self._profile_cache[key] = (time.monotonic(), value)

    def is_profile_stale(self, model_key: str) -> bool:
        """最近一次 `get_model_profile(model_key)` 是否返回了拉取失败后沿用的旧画像。

        用独立查询而不是在画像 dict 里塞标记键：画像会被原样序列化进事件、
        参与相等比较，私有键会漏到这些下游。
        """
        return model_key in self._profile_stale_keys

    def _remember_profile(self, model_key: str, profile: Any) -> None:
        self._set_cached(model_key, profile)
        self._profile_stale_keys.discard(model_key)
        if isinstance(profile, dict):
            self._profile_last_good[model_key] = (time.monotonic(), profile)

    def _profile_fallback(self, model_key: str, category: str, detail: str = "") -> dict[str, Any]:
        """拉取失败：保留期内沿用上次成功的画像，否则退回空画像（视为能力未知）。

        失败结果不写 TTL 缓存，下一次调用照常重试。
        """
        entry = self._profile_last_good.get(model_key)
        if entry is not None:
            succeeded_at, profile = entry
            age = time.monotonic() - succeeded_at
            if age <= PROFILE_STALE_MAX_AGE_SECONDS:
                self._profile_stale_keys.add(model_key)
                logger.warning(
                    "model-profile fetch failed for '%s' (%s%s); using stale profile from %ds ago",
                    model_key,
                    category,
                    detail,
                    int(age),
                )
                return profile
            del self._profile_last_good[model_key]
        self._profile_stale_keys.discard(model_key)
        # 未登录时每次调用都会走到这里，原先就是静默的，不升级为 warning 刷屏。
        level = logging.DEBUG if category == PROFILE_FAILURE_NO_CREDENTIALS else logging.WARNING
        logger.log(level, "model-profile fetch failed for '%s' (%s%s); no usable profile", model_key, category, detail)
        return {}

    async def get_model_profile(self, model_key: str) -> dict[str, Any]:
        """能力档案：团队版从 DAB 拉；Me 没有 DAB，从本地核心目录取（``local_model_profile``，含窗口）。
        DAB 拉取失败时在 `PROFILE_STALE_MAX_AGE_SECONDS` 内沿用上次成功的画像，可用
        `is_profile_stale` 识别；从未成功或旧值超期则返回 `{}`。
        """
        model_key = require_concrete_model_key(model_key)
        cached = self._get_cached(model_key)
        if cached is not None:
            self._profile_stale_keys.discard(model_key)
            return cached

        # 取不到 DAB 用软失败版本：Me 走本地目录（没有它窗口会落到默认 128K），再取不到才退化成「无档案」。
        dab = await try_remote_dab_context()
        if dab is None:
            return local_model_profile(model_key) or self._profile_fallback(model_key, PROFILE_FAILURE_NO_CREDENTIALS)

        url = f"{dab.api_base}/model-profile/{model_key}"
        try:
            async with cloud_client(timeout=10) as client:
                resp = await client.get(url, headers=dab.headers)
                if resp.status_code != 200:
                    return self._profile_fallback(model_key, PROFILE_FAILURE_HTTP_STATUS, f" {resp.status_code}")
                data = resp.json()
                profile = data.get("profile", {})
        except Exception as e:
            return self._profile_fallback(model_key, _profile_failure_category(e))
        self._remember_profile(model_key, profile)
        return profile

    async def get_agent_system_prompt(self, agent_name: str = "desktop") -> str:
        """旧 `agent_name` 查询，迁移窗口内只服务 `agent/role` 的回退。

        这里不再先试一遍新契约：调用方 `PromptResolver` 已经试过 `pipeline/slot`，
        再试一次等于每轮 prompt 构建多打一次 DAB。

        退役：最早 0.5.0，且 DAB 全部租户已提供 `pipeline/slot` 模板后，随
        `PromptResolver` 的 legacy 分支一起删除。
        """
        cache_key = f"_agent_prompt_{agent_name}"
        cached = self._get_cached(cache_key)
        if cached is not None:
            return cached

        dab = await try_remote_dab_context()
        if dab is None:
            return ""

        url = f"{dab.api_base}/system-prompts"
        try:
            async with cloud_client(timeout=10) as client:
                resp = await client.get(
                    url,
                    params={"agent_name": agent_name},
                    headers=dab.headers,
                )
                if resp.status_code != 200:
                    return ""
                data = resp.json()
                prompt_obj = data.get("prompt")
                text = prompt_obj.get("prompt_text", "") if prompt_obj else ""
                self._set_cached(cache_key, text)
                return text
        except Exception as e:
            logger.warning("agent system prompt fetch failed: %s", e)
            return ""

    async def get_enterprise_prompt_template(
        self,
        pipeline: str,
        slot: str,
    ) -> dict[str, Any] | None:
        """Fetch an enterprise prompt slot with ETag and non-stale offline fallback."""
        cache_key = f"{pipeline}:{slot}"
        now = int(time.time())
        cached = self._prompt_template_cache.get(cache_key)
        fresh = cached if cached and int(cached.get("expires_at", 0)) > now else None

        dab = await try_remote_dab_context()
        if dab is None:
            return fresh
        if fresh is None and self._prompt_backoff_until.get(cache_key, 0) > now:
            return None

        headers = dict(dab.headers)
        # 只在本地副本仍然有效时做条件请求。副本过期后必须无条件重取：否则
        # revision 未变的模板会被 DAB 的 304 永久挡在外面，只能靠企业改
        # revision 或用户重新登录才恢复（契约 §4.3 只约束了缓存仍有效的情形）。
        if fresh and fresh.get("etag"):
            headers["If-None-Match"] = str(fresh["etag"])
        try:
            async with cloud_client(timeout=10) as client:
                resp = await client.get(
                    f"{dab.api_base}/system-prompts",
                    params={"pipeline": pipeline, "slot": slot},
                    headers=headers,
                )
        except Exception as e:
            logger.warning(
                "enterprise prompt fetch failed for %s/%s: %s",
                pipeline,
                slot,
                e,
            )
            self._prompt_backoff_until[cache_key] = now + _PROMPT_ERROR_BACKOFF[503]
            return fresh

        if resp.status_code == 304:
            return fresh
        if resp.status_code != 200:
            backoff = _PROMPT_ERROR_BACKOFF.get(resp.status_code)
            if backoff is None:
                # 401 等凭据问题不退避：Host 推入新凭据会清缓存，下一轮直接重试。
                logger.warning(
                    "enterprise prompt HTTP %d for %s/%s",
                    resp.status_code,
                    pipeline,
                    slot,
                )
            else:
                self._prompt_backoff_until[cache_key] = now + backoff
            return fresh

        try:
            data = resp.json()
        except ValueError:
            data = None
        template = _parse_enterprise_template(data, resp.headers.get("etag", ""), now)
        if template is None:
            self._prompt_template_cache.pop(cache_key, None)
            self._prompt_backoff_until[cache_key] = now + _PROMPT_ABSENT_TTL
            return None
        self._prompt_template_cache[cache_key] = template
        self._prompt_backoff_until.pop(cache_key, None)
        return template
