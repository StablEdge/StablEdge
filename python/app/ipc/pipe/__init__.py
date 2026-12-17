"""宿主 ↔ sidecar 私有管道的 sidecar 侧（对齐稿 v0.1 §1、§4.2）。

对外只用这几样：`register`、`register_component`、`CallContext`、`PipeError`（登记方法和组件），
`PipeServer`、`take_over_stdio`、`write_hello`、`open_reader`、`FdSink`（入口接管 stdio 并起会话，见
`app.main`、`app.sidecar_pipe_serve`）。
本包 import 很轻，可以在重型 import 之前加载。
"""

from .registry import CallContext, PipeError, Registry, register, register_component
from .server import PipeServer, write_hello
from .stdio import FdSink, open_reader, take_over_stdio

__all__ = [
    "CallContext",
    "FdSink",
    "PipeError",
    "PipeServer",
    "Registry",
    "open_reader",
    "register",
    "register_component",
    "take_over_stdio",
    "write_hello",
]
