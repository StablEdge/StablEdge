"""SDK ERROR 日志里的异常文本：只留异常类型名，原文（open_id / chat_id / 正文）不落 fd 2。

两类记录（lark_oapi ws/client.py）：
- ``handle message failed, err: {e}`` 与 ``handle message failed, message_type: …, message_id: …, trace_id: …, err: {e}``
- ``receive message loop exit, err: {e}``
SDK 在 except 块里同步打这些日志，_fmt_log 可能在末尾追加 `` [conn_id=…]``（输出时换成 h: 哈希）。
"""

import logging
import sys
from collections.abc import Callable

import pytest

from connector_app.providers.lark_ws import (
    CONNECT_FAILED_LOG_PREFIX,
    HANDLE_FAILED_LOG_PREFIX,
    LOOP_EXIT_LOG_PREFIX,
    PING_FAILED_LOG_PREFIX,
    REDACTED_ERROR_TEXT,
    LarkLongConnection,
    conn_id_digest,
)
from connector_app.test_lark_ws import FakeLarkSdk, ImmediateLoop, sdk_logger  # noqa: F401  (fixture)

SECRETS = ("ou_private_9", "oc_private_chat", "私密正文")
LEAKY_TEXT = "'ou_private_9' in chat oc_private_chat: 私密正文"


def run_with_sdk_emitting(monkeypatch: pytest.MonkeyPatch, emit: Callable[[logging.Logger], None]) -> None:
    """按 _run 的真实顺序：import → 我们的配置 → 构造 Client（它会动 logger）→ start 里 SDK 打 ERROR。"""
    fake = FakeLarkSdk()

    def start(_client: object) -> None:
        emit(logging.getLogger("Lark"))

    fake.ws.Client.start = start
    monkeypatch.setitem(sys.modules, "lark_oapi", fake)
    LarkLongConnection(
        app_id="cli_app",
        app_secret="app-secret",
        loop=ImmediateLoop(),  # type: ignore[arg-type]
        on_event=lambda payload: None,
        on_error=lambda code: None,
    )._run()


def assert_clean(err: str) -> None:
    for value in SECRETS:
        assert value not in err


def test_handle_failed_inside_except_keeps_the_prefix_and_the_type(monkeypatch, sdk_logger, capfd) -> None:  # noqa: F811
    def emit(logger: logging.Logger) -> None:
        try:
            raise KeyError(LEAKY_TEXT)
        except KeyError as e:
            logger.error(f"{HANDLE_FAILED_LOG_PREFIX}, err: {e} [conn_id=c-1]")

    run_with_sdk_emitting(monkeypatch, emit)
    err = capfd.readouterr().err
    assert_clean(err)
    assert f"{HANDLE_FAILED_LOG_PREFIX}, err: KeyError [conn_id={conn_id_digest('c-1')}]" in err
    assert "c-1]" not in err


def test_handle_failed_with_message_ids_keeps_the_rest_of_the_record(monkeypatch, sdk_logger, capfd) -> None:  # noqa: F811
    def emit(logger: logging.Logger) -> None:
        try:
            raise ValueError(LEAKY_TEXT)
        except ValueError as e:
            logger.error(
                f"{HANDLE_FAILED_LOG_PREFIX}, message_type: event, message_id: m-1, trace_id: t-1, err: {e}",
                exc_info=True,
            )

    run_with_sdk_emitting(monkeypatch, emit)
    err = capfd.readouterr().err
    assert_clean(err)
    assert f"{HANDLE_FAILED_LOG_PREFIX}, message_type: event, message_id: m-1, trace_id: t-1, err: ValueError" in err
    assert "Traceback" not in err  # traceback 里同样是异常文本


def test_loop_exit_with_exc_info_is_reduced_to_the_type(monkeypatch, sdk_logger, capfd) -> None:  # noqa: F811
    class ConnectionClosedError(Exception):
        pass

    def emit(logger: logging.Logger) -> None:
        try:
            raise ConnectionClosedError(LEAKY_TEXT)
        except ConnectionClosedError as e:
            logger.error("%s, err: %s", LOOP_EXIT_LOG_PREFIX, e, exc_info=True)

    run_with_sdk_emitting(monkeypatch, emit)
    err = capfd.readouterr().err
    assert_clean(err)
    assert f"{LOOP_EXIT_LOG_PREFIX}, err: ConnectionClosedError" in err


@pytest.mark.parametrize(
    ("text", "shown"),
    [
        pytest.param(f"KeyError({LEAKY_TEXT!r})", "KeyError", id="type-name-parsed-from-text"),
        pytest.param(f"websockets.exceptions.ConnectionClosedError: {LEAKY_TEXT}", None, id="dotted-type-name"),
        pytest.param(LEAKY_TEXT, REDACTED_ERROR_TEXT, id="placeholder"),
    ],
)
@pytest.mark.parametrize("prefix", [HANDLE_FAILED_LOG_PREFIX, LOOP_EXIT_LOG_PREFIX])
def test_outside_an_except_block_the_type_is_parsed_or_redacted(
    prefix: str,
    text: str,
    shown: str | None,
    monkeypatch,
    sdk_logger,  # noqa: F811
    capfd,
) -> None:
    run_with_sdk_emitting(monkeypatch, lambda logger: logger.error(f"{prefix}, err: {text}"))
    err = capfd.readouterr().err
    assert_clean(err)
    expected = shown or "websockets.exceptions.ConnectionClosedError"
    assert f"{prefix}, err: {expected}" in err


CONN_URL = "wss://msg-frontier.feishu.cn/ws/v2?device_id=dev-cf-1&access_key=AK_SAMPLE&service_id=1&ticket=TK_SAMPLE"


@pytest.mark.parametrize("where", ["start", "_try_connect"])
def test_connect_failed_with_the_url_in_the_exception_keeps_only_the_type(
    where: str,
    monkeypatch,
    sdk_logger,  # noqa: F811
    capfd,
) -> None:
    """1.7.2 的 start（:168/:171）与 _try_connect（:404/:407）都在 except 里打 "connect failed, err: {e}"；
    websockets 的 InvalidURI 之类会把整条 conn_url 带进异常文本。"""

    class InvalidURI(Exception):
        pass

    def emit(logger: logging.Logger) -> None:
        try:
            raise InvalidURI(f"{CONN_URL} isn't a valid URI ({where})")
        except InvalidURI as e:
            logger.error(f"{CONNECT_FAILED_LOG_PREFIX}, err: {e} [conn_id=dev-cf-1]")

    run_with_sdk_emitting(monkeypatch, emit)
    err = capfd.readouterr().err
    for value in ("AK_SAMPLE", "TK_SAMPLE", "dev-cf-1", "msg-frontier"):
        assert value not in err
    assert f"{CONNECT_FAILED_LOG_PREFIX}, err: InvalidURI [conn_id={conn_id_digest('dev-cf-1')}]" in err


def test_ping_failed_warning_keeps_only_the_type(monkeypatch, sdk_logger, capfd) -> None:  # noqa: F811
    """1.7.2 的 _ping_loop（:189）在 except 里以 WARN 打 "ping failed, err: {e}"。"""

    class ConnectionClosedError(Exception):
        pass

    def emit(logger: logging.Logger) -> None:
        try:
            raise ConnectionClosedError(f"{CONN_URL} closed for ou_private_9 in oc_private_chat")
        except ConnectionClosedError as e:
            logger.warning(f"{PING_FAILED_LOG_PREFIX}, err: {e} [conn_id=dev-cf-1]")

    run_with_sdk_emitting(monkeypatch, emit)
    err = capfd.readouterr().err
    assert_clean(err)
    for value in ("AK_SAMPLE", "TK_SAMPLE", "dev-cf-1", "msg-frontier", CONN_URL):
        assert value not in err
    assert f"{PING_FAILED_LOG_PREFIX}, err: ConnectionClosedError [conn_id={conn_id_digest('dev-cf-1')}]" in err
