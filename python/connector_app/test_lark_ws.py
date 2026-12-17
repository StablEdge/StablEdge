"""长连接路径：typed 之前先拿原始 JSON，补回 SDK 模型丢掉的 sender_id.app_id。"""

import json
import logging
import sys
from collections.abc import Callable
from types import SimpleNamespace

import pytest

from connector_app import generated_inbound as wire
from connector_app.providers.base import ProviderPayloadError
from connector_app.providers.lark import LarkAdapter
from connector_app.providers.lark_diag import VERBOSE_ENV
from connector_app.providers.lark_inbound import event_payload
from connector_app.providers.lark_ws import (
    _DISPATCH_METHODS,
    LARK_BOT_SENDER_TAP_UNAVAILABLE,
    RAW_PAYLOAD_LOG_PREFIX,
    SDK_LOG_LEVEL,
    LarkLongConnection,
    _drop_payload_records,
    _move_sdk_logs_off_stdout,
    conn_id_digest,
    raw_event,
)
from connector_app.transport import InMemoryTransport


class ImmediateLoop:
    """``call_soon_threadsafe`` 就地执行，测试里不需要真的跨线程。"""

    def call_soon_threadsafe(self, callback: Callable[..., None], *args: object) -> None:
        callback(*args)


def raw(sender: dict[str, object], *, mentions: object = None, message_id: str = "om-ws") -> bytes:
    message: dict[str, object] = {
        "message_id": message_id,
        "chat_id": "oc-1",
        "chat_type": "group",
        "message_type": "text",
        "content": json.dumps({"text": "build passed"}),
        "create_time": "1730600000123",
    }
    if mentions is not None:
        message["mentions"] = mentions
    body = {
        "schema": "2.0",
        "header": {"event_type": "im.message.receive_v1"},
        "event": {"sender": sender, "message": message},
    }
    return json.dumps(body).encode()


class SdkLikeHandler:
    """模仿 SDK：把原始 JSON 转成 typed 对象，**丢掉 sender_id.app_id**（UserId 模型没有它）。"""

    def __init__(self, on_message: Callable[[object], None]) -> None:
        self._on_message = on_message

    def _do_without_validation(self, payload: bytes) -> None:
        event = json.loads(payload)["event"]
        ids = event["sender"].get("sender_id", {})
        typed_sender = SimpleNamespace(
            sender_type=event["sender"].get("sender_type"),
            sender_id=SimpleNamespace(
                open_id=ids.get("open_id"), user_id=ids.get("user_id"), union_id=ids.get("union_id")
            ),
        )
        message = SimpleNamespace(**{key: None for key in ("root_id", "parent_id", "thread_id")}, **event["message"])
        message.mentions = None
        self._on_message(SimpleNamespace(event=SimpleNamespace(message=message, sender=typed_sender)))


def through_long_connection(payload: bytes) -> list[dict[str, object]]:
    forwarded: list[dict[str, object]] = []
    conn = LarkLongConnection(
        app_id="cli_app",
        app_secret="app-secret",
        loop=ImmediateLoop(),  # type: ignore[arg-type]
        on_event=forwarded.append,
        on_error=lambda code: None,
    )
    handler = SdkLikeHandler(conn._handle)
    conn.tap_raw(handler)
    handler._do_without_validation(payload)
    return forwarded


def adapter() -> LarkAdapter:
    lark = LarkAdapter(InMemoryTransport(), "cli_app", "app-secret")
    lark._bot_open_id = "ou-bot"
    return lark


def test_another_bot_keeps_its_app_id_through_the_long_connection() -> None:
    [payload] = through_long_connection(raw({"sender_type": "app", "sender_id": {"app_id": "cli_ci"}}))
    event = adapter().normalize(payload, account_id="cli_app")
    assert event["sender"]["id"] == "cli_ci"
    assert wire.sender_is_bot(event["sender"]) is True


def test_without_the_raw_tap_the_same_bot_would_be_unmapped() -> None:
    # 反证：只走 typed 时 app_id 丢了，这条会被当成"认不出的机器人"丢掉——这正是要修的问题。
    forwarded: list[object] = []
    SdkLikeHandler(forwarded.append)._do_without_validation(
        raw({"sender_type": "app", "sender_id": {"app_id": "cli_ci"}})
    )
    payload = event_payload(forwarded[0])
    assert payload is not None
    with pytest.raises(ProviderPayloadError):
        adapter().normalize(payload, account_id="cli_app")


def test_our_own_app_id_through_the_long_connection_is_dropped() -> None:
    [payload] = through_long_connection(raw({"sender_type": "app", "sender_id": {"app_id": "cli_app"}}))
    with pytest.raises(ProviderPayloadError):
        adapter().normalize(payload, account_id="cli_app")


def test_raw_mentions_replace_the_typed_ones() -> None:
    mentions = [{"key": "@_user_1", "id": {"open_id": "ou-bot"}, "name": "StablEdge"}]
    [payload] = through_long_connection(
        raw({"sender_type": "user", "sender_id": {"open_id": "ou-9"}}, mentions=mentions)
    )
    event = adapter().normalize(payload, account_id="cli_app")
    assert wire.message_mentioned(event["message"]) is True


def test_a_handler_without_either_entry_point_degrades_once_and_keeps_the_typed_flow(capfd) -> None:
    degraded: list[str] = []
    conn = LarkLongConnection(
        app_id="cli_app",
        app_secret="app-secret",
        loop=ImmediateLoop(),  # type: ignore[arg-type]
        on_event=lambda payload: None,
        on_error=degraded.append,
    )
    assert conn.tap_raw(object()) is False
    assert conn.tap_raw(object()) is False
    # 账号状态里要看得见（degrade），且只报一次；stderr 只有具名常量。
    assert degraded == [LARK_BOT_SENDER_TAP_UNAVAILABLE]
    assert capfd.readouterr().err.count(LARK_BOT_SENDER_TAP_UNAVAILABLE) == 1


def test_a_working_tap_reports_nothing() -> None:
    degraded: list[str] = []
    conn = LarkLongConnection(
        app_id="cli_app",
        app_secret="app-secret",
        loop=ImmediateLoop(),  # type: ignore[arg-type]
        on_event=lambda payload: None,
        on_error=degraded.append,
    )
    assert conn.tap_raw(SdkLikeHandler(lambda data: None)) is True
    assert degraded == []


def test_the_installed_sdk_still_has_the_entry_point_we_wrap() -> None:
    # SDK 升级若删掉/改名这个私有方法，原始 JSON 就拿不到了：让这里直接红，而不是线上静默丢机器人消息。
    dispatcher = pytest.importorskip("lark_oapi.event.dispatcher_handler")
    handler_type = dispatcher.EventDispatcherHandler
    assert any(callable(getattr(handler_type, name, None)) for name in _DISPATCH_METHODS)
    assert callable(getattr(handler_type, _DISPATCH_METHODS[0], None))


def test_unreadable_raw_payloads_leave_the_typed_flow_alone() -> None:
    assert raw_event(b"\xff\xfe") is None
    assert raw_event(b"not json") is None
    assert raw_event(json.dumps({"event": {"message": {}}}).encode()) is None


@pytest.fixture
def sdk_logger():
    """隔离 "Lark" logger：测试装上的 handler / 级别在结束后还原。"""
    logger = logging.getLogger("Lark")
    saved = (list(logger.handlers), list(logger.filters), logger.level, logger.propagate)
    yield logger
    logger.handlers[:] = saved[0]
    logger.filters[:] = saved[1]
    logger.setLevel(saved[2])
    logger.propagate = saved[3]


class FakeLarkSdk:
    """够 _run 跑完一遍的假 lark_oapi：记录 ws.Client 收到的 log_level，start 立即返回。"""

    def __init__(self) -> None:
        self.log_levels: list[object] = []
        sdk = self

        class Builder:
            def register_p2_im_message_receive_v1(self, handler: object) -> "Builder":
                return self

            def build(self) -> object:
                return SdkLikeHandler(lambda data: None)

        class Client:
            def __init__(self, app_id: str, app_secret: str, *, event_handler: object, log_level: object) -> None:
                sdk.log_levels.append(log_level)
                # 像真 SDK 一样在构造时重新配置 "Lark" logger；这里更狠：调到 DEBUG 并自己加一个裸 handler。
                sdk_logger = logging.getLogger("Lark")
                sdk_logger.setLevel(logging.DEBUG)
                sdk_logger.addHandler(logging.StreamHandler(sys.stderr))

            def start(self) -> None:
                # 连上之后第一帧数据：SDK 按 DEBUG / INFO 打出整条事件。
                sdk_logger = logging.getLogger("Lark")
                sdk_logger.debug(f"{RAW_PAYLOAD_LOG_PREFIX}, payload: ou-after-client-debug")
                sdk_logger.info(f"{RAW_PAYLOAD_LOG_PREFIX}, payload: ou-after-client-info")

        self.EventDispatcherHandler = SimpleNamespace(builder=lambda key, token: Builder())
        self.ws = SimpleNamespace(Client=Client)
        self.LogLevel = SimpleNamespace(DEBUG="DEBUG-LEVEL", INFO="INFO-LEVEL")


def test_verbose_never_turns_the_sdk_to_debug(monkeypatch, sdk_logger) -> None:
    fake = FakeLarkSdk()
    monkeypatch.setitem(sys.modules, "lark_oapi", fake)
    for verbose in ("1", None):
        if verbose:
            monkeypatch.setenv(VERBOSE_ENV, verbose)
        else:
            monkeypatch.delenv(VERBOSE_ENV, raising=False)
        conn = LarkLongConnection(
            app_id="cli_app",
            app_secret="app-secret",
            loop=ImmediateLoop(),  # type: ignore[arg-type]
            on_event=lambda payload: None,
            on_error=lambda code: None,
        )
        conn._run()
    assert fake.log_levels == ["INFO-LEVEL", "INFO-LEVEL"]
    assert SDK_LOG_LEVEL == "INFO"


def test_logger_reconfigured_by_the_client_constructor_still_drops_raw_events(monkeypatch, sdk_logger, capfd) -> None:
    # 按 _run 的真实顺序：import → 我们的配置 → 构造 Client（它会动 logger）→ start。
    monkeypatch.setitem(sys.modules, "lark_oapi", FakeLarkSdk())
    LarkLongConnection(
        app_id="cli_app",
        app_secret="app-secret",
        loop=ImmediateLoop(),  # type: ignore[arg-type]
        on_event=lambda payload: None,
        on_error=lambda code: None,
    )._run()
    err = capfd.readouterr().err
    assert "ou-after-client-debug" not in err
    assert "ou-after-client-info" not in err


def test_the_real_sdk_client_constructor_does_not_reopen_the_raw_event_log(sdk_logger, capfd) -> None:
    lark = pytest.importorskip("lark_oapi")
    _move_sdk_logs_off_stdout()
    lark.ws.Client("cli_app", "app-secret", event_handler=None, log_level=getattr(lark.LogLevel, SDK_LOG_LEVEL))
    _move_sdk_logs_off_stdout()  # _run 在构造之后再套一次
    sdk_logger.debug(f"{RAW_PAYLOAD_LOG_PREFIX}, payload: ou-real-debug")
    sdk_logger.info(f"{RAW_PAYLOAD_LOG_PREFIX}, payload: ou-real-info")
    out, err = capfd.readouterr()
    for value in ("ou-real-debug", "ou-real-info"):
        assert value not in err
        assert value not in out


@pytest.mark.parametrize("level", [logging.DEBUG, logging.INFO])
def test_sdk_records_carrying_the_raw_event_are_dropped(level: int, sdk_logger, capfd) -> None:
    _move_sdk_logs_off_stdout()
    sdk_logger.setLevel(logging.DEBUG)
    record = logging.LogRecord("Lark", level, __file__, 0, f"{RAW_PAYLOAD_LOG_PREFIX}, payload: x", None, None)
    assert not _drop_payload_records(record)
    sdk_logger.handle(record)
    assert RAW_PAYLOAD_LOG_PREFIX not in capfd.readouterr().err


def test_verbose_stderr_never_contains_ids_or_text_from_the_event(monkeypatch, sdk_logger, capfd) -> None:
    """断言落在进程真实的 fd 2 上（capfd）：宿主镜像的就是这一路。"""
    monkeypatch.setenv(VERBOSE_ENV, "1")
    _move_sdk_logs_off_stdout()  # SDK handler 指向此刻的 sys.stderr，即 capfd 接管的 fd 2
    # 即便有人把级别调回 DEBUG，filter 这一层也要拦住。
    sdk_logger.setLevel(logging.DEBUG)
    payload = raw({"sender_type": "user", "sender_id": {"open_id": "ou-private-9", "union_id": "on-private"}})
    payload = payload.replace(b"build passed", "私密正文".encode())
    # SDK 收到数据帧时打的那条（ws/client.py _handle_data_frame），带整条事件。
    sdk_logger.debug(f"{RAW_PAYLOAD_LOG_PREFIX}, message_type: event, payload: {payload.decode()}")
    # 真实 _fmt_log 格式：URL 查询串带凭据，末尾追加 [conn_id=<device_id>]。
    sdk_logger.info(
        "connected to wss://example/ws?device_id=dev-example-1&access_key=AK_EXAMPLE&service_id=1&ticket=TK_EXAMPLE"
        " [conn_id=dev-example-1]"
    )
    [forwarded] = through_long_connection(payload)
    adapter().normalize(forwarded, account_id="cli_app")
    out, err = capfd.readouterr()
    assert "inbound shape" in err
    assert "connected to wss://example" in err  # 别的 SDK 日志照常放行，证明 handler 确实接在 fd 2 上
    assert f"[conn_id={conn_id_digest('dev-example-1')}]" in err
    for value in ("ou-private-9", "on-private", "私密正文", "AK_EXAMPLE", "TK_EXAMPLE", "dev-example-1"):
        assert value not in err
        assert value not in out


def test_raw_structure_with_app_id_logs_only_key_names(monkeypatch, capsys) -> None:
    monkeypatch.setenv(VERBOSE_ENV, "1")
    sender = {"sender_type": "app", "sender_id": {"app_id": "cli_secret_ci", "open_id": "ou-secret-bot"}}
    [payload] = through_long_connection(raw(sender, message_id="om-secret"))
    adapter().normalize(payload, account_id="cli_app")
    logged = capsys.readouterr().err
    assert "inbound shape" in logged
    assert "app_id" in logged and "sender_id" in logged
    for value in ("cli_secret_ci", "ou-secret-bot", "om-secret", "build passed"):
        assert value not in logged
