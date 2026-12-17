"""Me 的进程内模型核心客户端（对齐稿 v0.1 §8.1.2、§9.2）。

me-core 不再是独立进程：MH 作为 Python 包 ``stabledge_mh`` 跑在 sidecar 里，sidecar 直接调它的
``MeCore`` 对象，不再走本机 HTTP / SSE。这里只定义 sidecar 推理路径要用到的**窄接口**
（:class:`MeCoreClient`）和进程级的安装点；真正的 ``stabledge_mh.MeCore`` 适配在组件化迁移批里接上，
接上之前没有客户端，调用一律得到 ``ME_CORE_NOT_READY``。

- 请求体和流事件沿用 ``/v1/messages`` 的形状：``messages`` 回 Anthropic 消息体，``messages_stream``
  逐个给出 :class:`StreamEvent`，``data`` 就是原来一帧 SSE 的 JSON。
- 失败抛 :class:`CoreError`，字段和原来的 CommonResponse 错误体一一对应。
- 同步入口（LangChain 的 sync bridge）把调用投递到安装时所在的事件循环上跑：组件里的 SQLite、
  上游 transport 都绑在那个循环上，不能在别的循环里用。
"""

from __future__ import annotations

import asyncio
import threading
from collections.abc import AsyncIterator, Awaitable, Callable, Iterator, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Final, Protocol, TypeVar

#: 组件还没装上（sidecar 刚起、迁移批之前）或已经关掉。
CODE_NOT_READY: Final = "ME_CORE_NOT_READY"
HTTP_SERVICE_UNAVAILABLE: Final = 503
NOT_READY_MESSAGE: Final = "本地模型核心尚未就绪，请稍候重试。"
#: 同步入口不能在组件所在的事件循环线程里调用（会自己等自己）。
SYNC_ON_LOOP_MESSAGE: Final = "不能在本地模型核心的事件循环线程里同步调用它"

#: Q-554b：期望配置版本和生效版本不一致，组件没发请求、没记用量行。只有组件进程内比较失败时才会带
#: ``precondition_failed``；码本身不可信（上游可以回同名码），见 :data:`RESERVED_ERROR_CODES`。
CODE_CONFIG_REVISION_MISMATCH: Final = "CONFIG_REVISION_MISMATCH"
#: 期望配置版本带到了组件不支持的入口（流式、生图……），没发请求。
CODE_CONFIG_REVISION_UNSUPPORTED: Final = "CONFIG_REVISION_UNSUPPORTED"
#: 只许组件自己抛的码。没带 ``precondition_failed`` 却是这两个码的，写进错误体时改成 ``HTTP_<状态码>``。
RESERVED_ERROR_CODES: Final = frozenset({CODE_CONFIG_REVISION_MISMATCH, CODE_CONFIG_REVISION_UNSUPPORTED})
#: 装着的组件不认期望配置版本（旧包）：sidecar 自己拒，不发请求。
CODE_REVISION_CHECK_UNSUPPORTED: Final = "CORE_REVISION_CHECK_UNSUPPORTED"
#: 装着的组件不认调用方给的上游请求数上限（旧包）：sidecar 自己拒，不发请求。
CODE_ATTEMPT_CAP_UNSUPPORTED: Final = "CORE_ATTEMPT_CAP_UNSUPPORTED"
#: 错误体里的类型化标记：只有 sidecar 按组件的 ``CoreError.precondition_failed`` 写，``detail`` 写不进来。
BODY_PRECONDITION_FAILED: Final = "precondition_failed"
BODY_RESERVED_CODE: Final = "reserved_code"

#: 组件 ``detail`` 字典平铺进错误体时不能带的键：信封字段，以及错误分类会先于 ``message`` 读到的
#: 原文 / 错误码字段（``proxy.errors`` 的 ``_DETAIL_FIELDS`` / ``_CODE_FIELDS``）。带上就会盖掉上游原文或错误码。
_BODY_RESERVED_KEYS: Final = frozenset(
    {
        "success",
        "error_code",
        "message",
        "retryable",
        "detail",
        "error",
        "code",
        "errorCode",
        "category",
        "type",
        BODY_PRECONDITION_FAILED,
    }
)

_T = TypeVar("_T")


@dataclass(frozen=True, slots=True)
class CallContext:
    """一次调用的归属，写进组件的用量记录（§8.1.2）。"""

    trace_id: str = ""
    request_id: str = ""
    #: 会话或线程标识。
    caller: str = ""
    #: 用量用途（对话、标题、生图……），原来的 ``X-Usage-Purpose``。
    purpose: str = ""
    deadline_ms: int | None = None
    #: 只对 ``image_submit`` / ``video_submit`` 生效：同一个键直接返回已建的任务（团队版的 ``Idempotency-Key``）。
    #: ``request_id`` 只用于日志追踪，不参与去重。
    idempotency_key: str = ""
    #: Q-554b，只对非流式 ``messages`` 生效：空 = 不检查；否则只在它等于生效版本时才发，并全程用那一版配置。
    expected_config_revision: str = ""
    #: 只对非流式 ``messages`` 生效：``None`` = 不限（照组件自己的上界）；否则组件按它和自己算出的上界取小。
    max_upstream_attempts: int | None = None


@dataclass(frozen=True, slots=True)
class StreamEvent:
    """流里的一帧：``event`` 是 Anthropic 事件名，``data`` 和原来 SSE 的 ``data:`` JSON 相同。"""

    event: str
    data: dict[str, Any] = field(default_factory=dict)


class CoreError(Exception):
    """组件调用失败。字段与原来 CommonResponse 错误体对应：``error_code`` / ``message`` / ``retryable``。"""

    def __init__(
        self,
        code: str,
        message: str = "",
        *,
        status: int = 500,
        retryable: bool | None = None,
        detail: dict[str, Any] | None = None,
        precondition_failed: bool = False,
    ) -> None:
        super().__init__(f"{code}: {message}" if message else code)
        self.code = code
        self.message = message
        self.status = status
        self.retryable = retryable
        self.detail = detail
        #: 组件在进程内比较配置版本失败（没发请求）。只从组件同名属性取，不从任何响应里取。
        self.precondition_failed = precondition_failed

    def body(self) -> dict[str, Any]:
        """CommonResponse 形状的错误体，交给原有的错误分类（``http_error_from_response``）。

        ``detail`` 字典平铺到顶层，不放在 ``"detail"`` 键下：错误分类取原文时先读 ``detail`` 再读
        ``message``，字典会让它退回「Backend LLM HTTP <状态码>」，上游原文丢掉（P-036）。
        request_id、upstream_error、retry_after_seconds 等字段错误分类在顶层同样读得到。
        """
        body: dict[str, Any] = {
            key: value for key, value in (self.detail or {}).items() if key not in _BODY_RESERVED_KEYS
        }
        code = self.code
        if code in RESERVED_ERROR_CODES and not self.precondition_failed:
            code = f"HTTP_{self.status}"
            body[BODY_RESERVED_CODE] = self.code
        body.update(success=False, error_code=code, message=self.message)
        if isinstance(self.retryable, bool):
            body["retryable"] = self.retryable
        if self.precondition_failed:
            body[BODY_PRECONDITION_FAILED] = True
        return body


class MeCoreClient(Protocol):
    """sidecar 推理路径要用的那几个入口，签名照 ``stabledge_mh.MeCore``。"""

    def public_models(self) -> list[dict[str, Any]]: ...

    async def messages(self, body: Mapping[str, Any], *, ctx: CallContext) -> dict[str, Any]: ...

    def messages_stream(self, body: Mapping[str, Any], *, ctx: CallContext) -> AsyncIterator[StreamEvent]: ...

    async def image_submit(self, body: Mapping[str, Any], *, ctx: CallContext) -> dict[str, Any]: ...

    async def image_task(self, task_id: str) -> dict[str, Any]: ...

    async def image_cancel(self, task_id: str) -> dict[str, Any]: ...

    def media_file(self, file_id: str) -> Path: ...

    async def config_request(
        self,
        method: str,
        path: str,
        *,
        body: Any = None,
        query: Mapping[str, str] | None = None,
        locale: str | None = None,
    ) -> Any: ...


@dataclass(slots=True)
class _Installed:
    client: MeCoreClient
    loop: asyncio.AbstractEventLoop


_lock = threading.Lock()
_installed: _Installed | None = None


def install(client: MeCoreClient, loop: asyncio.AbstractEventLoop | None = None) -> None:
    """组件初始化成功后装上（在组件所在的事件循环里调用，或显式给出那个循环）。"""
    global _installed
    with _lock:
        _installed = _Installed(client, loop or asyncio.get_running_loop())


def clear() -> None:
    global _installed
    with _lock:
        _installed = None


def is_installed() -> bool:
    """本地核心已装上（只有 Me 会装）；团队版永远 False，供热路径零开销判断。"""
    return _installed is not None


def not_ready() -> CoreError:
    return CoreError(CODE_NOT_READY, NOT_READY_MESSAGE, status=HTTP_SERVICE_UNAVAILABLE, retryable=True)


def _current() -> _Installed:
    installed = _installed
    if installed is None:
        raise not_ready()
    return installed


def current() -> MeCoreClient:
    """当前组件；没装上时抛 ``ME_CORE_NOT_READY``（可重试）。"""
    return _current().client


def _submit(installed: _Installed, make: Callable[[], Awaitable[_T]]) -> _T:
    try:
        running = asyncio.get_running_loop()
    except RuntimeError:
        running = None
    if running is installed.loop:
        raise RuntimeError(SYNC_ON_LOOP_MESSAGE)

    async def call() -> _T:
        return await make()

    return asyncio.run_coroutine_threadsafe(call(), installed.loop).result()


def call_sync(make: Callable[[MeCoreClient], Awaitable[_T]]) -> _T:
    """同步调用一次组件：``make(client)`` 在组件的事件循环里执行，这里阻塞等结果。"""
    installed = _current()
    return _submit(installed, lambda: make(installed.client))


async def call_async(make: Callable[[MeCoreClient], Awaitable[_T]]) -> _T:
    """在任意事件循环里调一次组件：已在组件的循环上就直接等，否则投递过去再等结果。"""
    installed = _current()
    if asyncio.get_running_loop() is installed.loop:
        return await make(installed.client)

    async def call() -> _T:
        return await make(installed.client)

    return await asyncio.wrap_future(asyncio.run_coroutine_threadsafe(call(), installed.loop))


def iterate_sync(make: Callable[[MeCoreClient], AsyncIterator[_T]]) -> Iterator[_T]:
    """同步迭代组件的异步流；提前退出时在组件的循环里关掉流（取消上游）。"""
    installed = _current()
    stream = make(installed.client)
    sentinel = object()

    async def step() -> Any:
        try:
            return await stream.__anext__()
        except StopAsyncIteration:
            return sentinel

    try:
        while True:
            item = _submit(installed, step)
            if item is sentinel:
                return
            yield item
    finally:
        aclose = getattr(stream, "aclose", None)
        if aclose is not None:
            try:
                _submit(installed, aclose)
            except Exception:  # noqa: BLE001 — 收尾失败不盖过原来的异常
                pass
