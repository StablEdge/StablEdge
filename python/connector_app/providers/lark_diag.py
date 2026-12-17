"""飞书 provider 的诊断输出：只在宿主开了 verbose 时写 stderr，且只写**形状**不写值。

为什么要形状日志：机器人发送者、``mentions[].id`` 在实时事件与列表接口里形状不同，而且有几处
还没实测过（见 :mod:`connector_app.providers.lark_inbound`）。排查"为什么这条消息被当成本机器人
丢掉 / 为什么 mentioned 是 false"时，需要知道平台实际推来的是哪种形状；但 open_id、app_id、
名字和正文都是用户数据，宿主会把 stderr 镜像进自己的日志，所以这里只留键名与类型。
"""

import json
import os
import sys

#: 宿主在 debug 构建里设置的开关；与 SDK 的 DEBUG 日志共用一个。
VERBOSE_ENV = "STABLEDGE_CONNECTOR_VERBOSE"
TRACE_PREFIX = "[lark]"


def verbose() -> bool:
    """Whether the Host asked for wire-level diagnostics (debug builds only)."""
    return bool(os.environ.get(VERBOSE_ENV))


def trace(message: str) -> None:
    """One diagnostic line, always on stderr — stdout is the frame protocol stream."""
    print(f"{TRACE_PREFIX} {message}", file=sys.stderr, flush=True)


def shape_of(value: object) -> object:
    """把一个 JSON 值换成它的结构：对象保留键名，叶子只剩类型名，数组列出去重后的元素形状。"""
    if isinstance(value, dict):
        return {str(key): shape_of(item) for key, item in sorted(value.items(), key=lambda pair: str(pair[0]))}
    if isinstance(value, list):
        shapes = {json.dumps(shape_of(item), sort_keys=True): shape_of(item) for item in value}
        return [shapes[key] for key in sorted(shapes)]
    if isinstance(value, bool):
        return "bool"
    if isinstance(value, int):
        return "int"
    if isinstance(value, float):
        return "float"
    if isinstance(value, str):
        return "str"
    if value is None:
        return "null"
    return type(value).__name__


def log_inbound_shape(origin: str, sender: object, mentions: object) -> None:
    """记一行入站事件里 sender 与 mentions 的结构；不开 verbose 时什么都不做。"""
    if not verbose():
        return
    sender_shape = json.dumps(shape_of(sender), sort_keys=True, separators=(",", ":"))
    mention_shape = json.dumps(shape_of(mentions), sort_keys=True, separators=(",", ":"))
    trace(f"inbound shape origin={origin} sender={sender_shape} mentions={mention_shape}")
