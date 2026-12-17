"""sidecar 侧的方法表和组件表（与 Me 的约定第 2、3 条）。

方法::

    async def reload(params: dict, ctx: CallContext) -> dict: ...
    register("skills.reload", reload, timeout_s=30)

    async def chat(params: dict, ctx: CallContext):   # kind="stream"：异步生成器
        yield {"event": "delta", ...}                 # dict → 一个 `chunk`
        yield b"..."                                  # bytes → 二进制帧（超块大小自动拆）
    register("chat.send", chat, kind="stream", timeout_s=600)

- 业务错误抛 `PipeError(code, message, data)`，原样进 `res.err`（`data` 放在 `err.detail`）。
- 其他异常一律回 `PIPE_INTERNAL`，堆栈只进 sidecar 日志。
- 超时取登记的 `timeout_s` 和调用方 `deadline_ms` 里较短的一个：调用方只能缩短、不能延长。
- `cancellable=False` 的方法收到 `cancel` 也跑完（如写盘中途不能断的），结果宿主会丢掉。

组件::

    async def start() -> dict:            # 重型 import 之后、ready 之前调用
        return {"version": "1.2.0"}       # 报告；默认 ok=True
    register_component("me_core", start)

start 超过 5 s 不挡 `ready`：`ready` 里先报 `COMPONENT_START_TIMEOUT`，start 继续跑，跑完再发
`note{method: component.ready, params: {name, report}}`。
"""

from __future__ import annotations

from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass
from typing import Any, Final, Literal

from .spec import F

UNARY: Final = "unary"
STREAM: Final = "stream"
Kind = Literal["unary", "stream"]


class PipeError(Exception):
    """被调方抛给调用方的业务错误。"""

    def __init__(self, code: str, message: str, data: Any = None) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message
        self.data = data

    def to_wire(self) -> dict[str, Any]:
        err: dict[str, Any] = {F.CODE: self.code, F.MESSAGE: self.message}
        if self.data is not None:
            err[F.DETAIL] = self.data
        return err


@dataclass(slots=True)
class CallContext:
    id: int
    method: str
    meta: dict[str, Any] | None
    # 实际生效的超时（秒）。
    timeout_s: float
    # 请求附带的二进制，没有时为 None。
    blob: AsyncIterator[bytes] | None


Handler = Callable[[dict[str, Any], CallContext], Any]
ComponentStart = Callable[[], Awaitable[dict[str, Any]]]


@dataclass(frozen=True, slots=True)
class Method:
    name: str
    handler: Handler
    kind: Kind
    host_only: bool
    timeout_s: float
    cancellable: bool


class Registry:
    def __init__(self) -> None:
        self.methods: dict[str, Method] = {}
        self.components: dict[str, ComponentStart] = {}

    def register(
        self,
        method: str,
        handler: Handler,
        *,
        kind: Kind = UNARY,
        host_only: bool = True,
        timeout_s: float,
        cancellable: bool = True,
    ) -> None:
        if kind not in (UNARY, STREAM):
            raise ValueError(f"pipe method {method}: unknown kind {kind!r}")
        if timeout_s <= 0:
            raise ValueError(f"pipe method {method}: timeout_s must be positive")
        if method in self.methods:
            raise ValueError(f"pipe method {method} registered twice")
        self.methods[method] = Method(method, handler, kind, host_only, timeout_s, cancellable)

    def register_component(self, name: str, start: ComponentStart) -> None:
        if name in self.components:
            raise ValueError(f"pipe component {name} registered twice")
        self.components[name] = start


DEFAULT_REGISTRY: Final = Registry()
register: Final = DEFAULT_REGISTRY.register
register_component: Final = DEFAULT_REGISTRY.register_component
