"""Lark long connection: the SDK's websocket client on its own thread.

Two SDK properties shape this design:

* ``lark_oapi.ws.client`` grabs an event loop **at import time** into a module global and
  ``Client.start()`` blocks on it forever. It therefore cannot be awaited from our loop; it
  has to own a thread, and the import has to happen *inside* that thread so the global loop
  belongs to it.
* Because that loop is a module global, a second ``Client`` in the same process would drive
  the first one's loop from the wrong thread. Hence one long connection per process; extra
  Lark accounts are reported instead of silently half-working (see ``main.py``).

另外，SDK 的 typed 模型会丢字段：``UserId`` 里没有 ``app_id``，而别的机器人发来的消息只能按 app_id
认。所以 :meth:`LarkLongConnection.tap_raw` 包住事件分发器的 ``_do_without_validation``，先拿到
原始 JSON 的 sender 与 mentions，再交给 typed 流程；:meth:`_handle` 用原始结构覆盖 typed 转出的
那两块。
"""

import asyncio
import hashlib
import json
import logging
import re
import sys
import threading
from collections.abc import Callable

from connector_app.providers.lark_inbound import event_payload as _event_payload


class LarkLongConnection:
    """Runs the SDK's websocket client on its own thread and hands events to our loop.

    ``on_event`` is invoked on ``loop`` via ``call_soon_threadsafe``; the SDK's callbacks run
    on its own thread, and touching connector state from there would race the frame writer.
    """

    def __init__(
        self,
        *,
        app_id: str,
        app_secret: str,
        loop: asyncio.AbstractEventLoop,
        on_event: Callable[[dict[str, object]], None],
        on_error: Callable[[str], None],
    ) -> None:
        self._app_id = app_id
        self._app_secret = app_secret
        self._loop = loop
        self._on_event = on_event
        self._on_error = on_error
        self._thread: threading.Thread | None = None
        #: 正在分发的那条事件的原始片段。分发是同步的（同一线程内 tap → typed → _handle），
        #: 所以一次只会有一条，不会串到别的事件上。
        self._raw: RawEvent | None = None
        self._tap_reported = False

    def start(self) -> None:
        # Daemon: the Host kills this process on stop, and the SDK offers no way to unblock
        # `start()` from outside, so the thread must not hold up interpreter shutdown.
        self._thread = threading.Thread(target=self._run, name="lark-ws", daemon=True)
        self._thread.start()

    def _run(self) -> None:
        try:
            # Imported here on purpose — see the module docstring: this binds the SDK's
            # module-global event loop to *this* thread.
            # Both codes are needed: the SDK is optional (absent → import-not-found) and
            # ships no type information when present (→ import-untyped).
            import lark_oapi as lark  # type: ignore[import-not-found, import-untyped]
        except Exception:
            self._report("CHANNEL_PROVIDER_LARK_SDK_MISSING")
            return
        _move_sdk_logs_off_stdout()
        try:
            handler = (
                lark.EventDispatcherHandler.builder("", "").register_p2_im_message_receive_v1(self._handle).build()
            )
            self.tap_raw(handler)
            client = lark.ws.Client(
                self._app_id,
                self._app_secret,
                event_handler=handler,
                # INFO keeps the one line that says whether the socket actually came up.
                # Its cost is bounded: the SDK logs per connect, not per message.
                #
                # Never DEBUG, not even in verbose: the SDK's DEBUG line for every data frame is
                # `receive message ... payload: <whole event>` — open_id / union_id / chat_id and
                # the message text, mirrored into the Host log. "Did the push arrive?" is answered
                # by our own shape-only line instead (lark_diag.log_inbound_shape, verbose only).
                log_level=getattr(lark.LogLevel, SDK_LOG_LEVEL),
            )
            # Client.__init__ re-configures the "Lark" logger (setLevel; a future version might
            # add a handler too). Re-apply ours *after* it so the stderr handler and the payload
            # filter are what actually runs once frames start arriving.
            _move_sdk_logs_off_stdout()
            client.start()
        except Exception:
            # Bad app id/secret, or the app has no long-connection permission. Report once;
            # the SDK already retries transport-level drops on its own.
            self._report("CHANNEL_PROVIDER_LARK_CONNECT_FAILED")

    def tap_raw(self, handler: object) -> bool:
        """在 typed 反序列化之前先看一眼原始事件；装上了返回 ``True``。

        SDK 长连接调的是私有的 ``_do_without_validation(payload: bytes)``；公开同名方法若存在也一并包住。
        解析失败不影响 typed 流程：只是少了 app_id，其余照旧。SDK 升级把两个方法都去掉时不崩：
        stderr 记一次 warning，并经 ``degrade`` 报 ``LARK_BOT_SENDER_TAP_UNAVAILABLE``（账号状态里可见：
        机器人消息识别不可用），继续走 typed（其他机器人因此被保守丢弃）。都只报一次。
        """
        tapped = False
        for name in _DISPATCH_METHODS:
            original = getattr(handler, name, None)
            if callable(original):
                setattr(handler, name, self._tapped(original))
                tapped = True
        if not tapped and not self._tap_reported:
            self._tap_reported = True
            print(f"[lark] warning {LARK_BOT_SENDER_TAP_UNAVAILABLE}", file=sys.stderr, flush=True)
            self._report(LARK_BOT_SENDER_TAP_UNAVAILABLE)
        return tapped

    def _tapped(self, original: Callable[[bytes], object]) -> Callable[[bytes], object]:
        def dispatch(payload: bytes) -> object:
            self._raw = raw_event(payload)
            try:
                return original(payload)
            finally:
                self._raw = None

        return dispatch

    def _handle(self, data: object) -> None:
        payload = _event_payload(data)
        if payload is not None and self._raw is not None:
            payload = overlay_raw(payload, self._raw)
        if payload is None:
            # A shape the SDK changed under us. Silent here means the socket looks perfectly
            # healthy while every message vanishes, so say so — on stderr, never stdout.
            print("[lark] dropped an event with an unexpected shape", file=sys.stderr, flush=True)
            return
        self._loop.call_soon_threadsafe(self._on_event, payload)

    def _report(self, error_code: str) -> None:
        # Errors cross the same bridge as events: stdout is a protocol stream with a single
        # writer, and a frame emitted from this thread could interleave with it.
        self._loop.call_soon_threadsafe(self._on_error, error_code)


#: 被包住的分发入口；第一个是 lark_oapi.ws.Client._handle_data_frame 实际调用的。
_DISPATCH_METHODS = ("_do_without_validation", "do_without_validation")
#: 上面两个入口都不存在（SDK 升级改了内部结构）：经 degrade 上报，stderr 只记这个名字，不带任何值。
#: docs/error-codes.md §22.4。
LARK_BOT_SENDER_TAP_UNAVAILABLE = "CHANNEL_PROVIDER_LARK_BOT_SENDER_TAP_UNAVAILABLE"


class RawEvent:
    """原始事件里 typed 模型会丢掉的部分：sender 与 mentions 整块保留。"""

    __slots__ = ("mentions", "message_id", "sender")

    def __init__(self, message_id: str, sender: dict[str, object], mentions: object) -> None:
        self.message_id = message_id
        self.sender = sender
        self.mentions = mentions


def raw_event(payload: object) -> RawEvent | None:
    """``bytes`` / ``str`` 的事件 JSON → 原始 sender / mentions；认不出时返回 ``None``。"""
    try:
        text = payload.decode("utf-8") if isinstance(payload, bytes | bytearray) else payload
        body = json.loads(text) if isinstance(text, str) else None
    except (UnicodeDecodeError, ValueError):
        return None
    event = body.get("event") if isinstance(body, dict) else None
    message = event.get("message") if isinstance(event, dict) else None
    sender = event.get("sender") if isinstance(event, dict) else None
    if not isinstance(message, dict) or not isinstance(sender, dict):
        return None
    message_id = message.get("message_id")
    if not isinstance(message_id, str) or not message_id:
        return None
    return RawEvent(message_id, sender, message.get("mentions"))


def overlay_raw(payload: dict[str, object], raw: RawEvent) -> dict[str, object]:
    """用原始 sender / mentions 替换 typed 转出的那两块；不是同一条消息就原样返回。"""
    message = payload.get("message")
    if not isinstance(message, dict) or message.get("message_id") != raw.message_id:
        return payload
    merged_message = dict(message)
    if isinstance(raw.mentions, list):
        merged_message["mentions"] = raw.mentions
    return {**payload, "sender": raw.sender, "message": merged_message}


def _move_sdk_logs_off_stdout() -> None:
    """Reattach the SDK's logger to stderr.

    ``lark_oapi.core.log`` installs a ``StreamHandler(sys.stdout)`` at import time, but
    stdout here is the frame protocol stream: one SDK log line lands in the middle of it
    and the Host drops that line as malformed JSON — silently losing whichever frame it
    collided with. stderr costs nothing (the Host mirrors it into its own log in dev and
    discards it otherwise).
    """
    sdk_logger = logging.getLogger("Lark")
    for handler in list(sdk_logger.handlers):
        sdk_logger.removeHandler(handler)
    # 第二道：logger 自身的 filter 对之后任何人加到它上面的 handler 都生效（按同一函数去重）。
    if _drop_payload_records not in sdk_logger.filters:
        sdk_logger.addFilter(_drop_payload_records)
    handler = logging.StreamHandler(sys.stderr)
    handler.setFormatter(logging.Formatter("[Lark] [%(levelname)s] %(message)s"))
    handler.addFilter(_drop_heartbeat_records)
    # 兜底：就算哪天级别被调回 DEBUG，带原始载荷的记录也不出这个 handler。
    handler.addFilter(_drop_payload_records)
    sdk_logger.addHandler(handler)
    # A root handler would put the same records back on stdout via propagation.
    sdk_logger.propagate = False


# The SDK pings every 90s and logs both halves at DEBUG. They say nothing a dropped link
# wouldn't: losing the socket is logged at INFO as "disconnected" / "trying to reconnect".
_HEARTBEAT_MESSAGES = ("ping success", "receive pong")


def _drop_heartbeat_records(record: logging.LogRecord) -> bool:
    return not record.getMessage().startswith(_HEARTBEAT_MESSAGES)


#: SDK 给整条原始事件打日志的记录开头（ws/client.py `_handle_data_frame`）：带用户 id 与正文，一律丢掉。
RAW_PAYLOAD_LOG_PREFIX = "receive message"
#: SDK 日志级别：固定 INFO，不跟 verbose 走（见 _run 里的注释）。
SDK_LOG_LEVEL = "INFO"


#: SDK 在 ERROR 级把异常文本整段拼进来的几类记录（ws/client.py）。异常文本可能带 open_id、chat_id、
#: 消息正文（例如 handler 里 KeyError 的键、解析失败时的原文），连接失败时还可能带含凭据的完整
#: conn_url（如 websockets 的 InvalidURI），只保留异常类型名。
HANDLE_FAILED_LOG_PREFIX = "handle message failed"
LOOP_EXIT_LOG_PREFIX = "receive message loop exit"
CONNECT_FAILED_LOG_PREFIX = "connect failed"
#: WARN 级（ws/client.py `_ping_loop`）：写帧失败时把异常文本拼进来，同样可能带 conn_url 与 id。
PING_FAILED_LOG_PREFIX = "ping failed"
_ERROR_TEXT_PREFIXES = (
    HANDLE_FAILED_LOG_PREFIX,
    LOOP_EXIT_LOG_PREFIX,
    CONNECT_FAILED_LOG_PREFIX,
    PING_FAILED_LOG_PREFIX,
)
#: 异常类型名哪儿都取不到时的占位。
REDACTED_ERROR_TEXT = "<redacted>"
#: "err: <文本>" / "err <文本>"；SDK 的 _fmt_log 可能在末尾追加 " [conn_id=...]"，那段保留（已换成哈希）。
_ERR_TEXT = re.compile(r"(?P<head>,\s*err:?\s*)(?P<text>.*?)(?P<tail>\s\[conn_id=[^\]\s]*\])?$", re.DOTALL)
#: 从异常文本开头认类型名：只认形如 `pkg.FooError` / `FooException` 的标识符，认不出就用占位。
_TYPE_NAME = re.compile(r"^(?:[A-Za-z_]\w*\.)*[A-Za-z_]\w{0,63}(?:Error|Exception|Exit|Interrupt|Timeout)\b")


def _exception_type_name(record: logging.LogRecord, text: str) -> str:
    """record.exc_info → 当前线程正在处理的异常（SDK 在 except 块里同步打日志）→ 文本开头 → 占位。"""
    for info in (record.exc_info, sys.exc_info()):
        if isinstance(info, tuple) and info[0] is not None:
            return info[0].__name__
    found = _TYPE_NAME.match(text)
    return found.group(0) if found else REDACTED_ERROR_TEXT


def _redact_error_text(record: logging.LogRecord, message: str) -> str:
    """把 err 之后的异常文本换成异常类型名，其余原样保留；异常的 traceback 也不再输出。"""
    found = _ERR_TEXT.search(message)
    if found is None:
        redacted = f"{message.split(',', 1)[0]}, err: {_exception_type_name(record, '')}"
    else:
        name = _exception_type_name(record, found.group("text"))
        redacted = f"{message[: found.start()]}{found.group('head')}{name}{found.group('tail') or ''}"
    # traceback 里同样是异常文本；类型名已经进了 msg。
    record.exc_info, record.exc_text, record.stack_info = None, None, None
    return redacted


#: SDK 连上 / 断开时在 INFO 级打出整条长连接 URL（ws/client.py `_connect` / `_disconnect`）。查询串里有
#: 连接凭据 access_key、ticket；不管实际带没带，一律从 `?`（或 `#`）起截掉，留 scheme / host / path 供排查。
CONNECTED_LOG_PREFIX = "connected to "
DISCONNECTED_LOG_PREFIX = "disconnected to "
_CONN_URL_PREFIXES = (CONNECTED_LOG_PREFIX, DISCONNECTED_LOG_PREFIX)
#: 截掉的查询串（含片段）换成这个。
REDACTED_URL_QUERY = "?<redacted>"
#: 前缀后的第一个空白前就是 URL；_fmt_log 在其后追加的 " [conn_id=…]" 不在 URL 里（另行哈希）。
_URL_QUERY = re.compile(r"^(?P<head>(?:dis)?connected to [^\s?#]*)[?#]\S*")

#: _fmt_log（ws/client.py:454-459）给每条记录追加 " [conn_id=<device_id>]"；device_id 来自 conn_url 查询串
#: （:201 / :207）。换成 sha256 前若干位：同一连接的日志仍能串起来，原值不出现。
CONN_ID_HASH_PREFIX = "h:"
CONN_ID_HASH_HEX_CHARS = 8
_CONN_ID = re.compile(r"\[conn_id=(?P<id>[^\]\s]+)\]")
#: 记录上的标记：logger 与 handler 两层 filter 会依次处理同一条记录，第二次直接放行，不再重算。
_REDACTED_MARK = "_stabledge_lark_redacted"


def conn_id_digest(conn_id: str) -> str:
    """``h:`` + sha256(conn_id 的 UTF-8) 十六进制的前 8 位。全模块只有这一处算哈希。"""
    digest = hashlib.sha256(conn_id.encode("utf-8")).hexdigest()[:CONN_ID_HASH_HEX_CHARS]
    return f"{CONN_ID_HASH_PREFIX}{digest}"


def _drop_payload_records(record: logging.LogRecord) -> bool:
    """SDK 日志过滤：丢原始载荷；其余记录截掉凭据、异常文本，并哈希 conn_id 后放行。"""
    if getattr(record, _REDACTED_MARK, False):
        return True
    message = record.getMessage()
    # 先认异常记录："receive message loop exit" 也以 RAW_PAYLOAD_LOG_PREFIX 开头，但要保留（截断后）。
    if message.startswith(_ERROR_TEXT_PREFIXES):
        message = _redact_error_text(record, message)
    elif message.startswith(_CONN_URL_PREFIXES):
        message = _URL_QUERY.sub(lambda m: f"{m.group('head')}{REDACTED_URL_QUERY}", message, count=1)
    elif message.startswith(RAW_PAYLOAD_LOG_PREFIX):
        return False
    message = _CONN_ID.sub(lambda m: f"[conn_id={conn_id_digest(m.group('id'))}]", message)
    # 一律先 getMessage 再重写 msg/args：%s + args 的写法同样被覆盖。
    record.msg, record.args = message, ()
    setattr(record, _REDACTED_MARK, True)
    return True
