"""SDK 连接日志：URL 查询串（access_key、ticket 等）截掉，scheme / host / path 保留；conn_id 换成 h: 哈希。

lark-oapi 1.7.2 ws/client.py：
- :210 ``logger.info(self._fmt_log("connected to {}", conn_url))``（``_connect``）
- :416 ``logger.info(self._fmt_log("disconnected to {}", self._conn_url))``（``_disconnect``）
- :454-459 ``_fmt_log``：``fmt.format(*args)``，``_conn_id`` 非空时追加 `` [conn_id={_conn_id}]``
- :201 / :207 ``_conn_id`` = URL 查询串的 device_id；:202 / :208 service_id 同样来自查询串，只用于 ping 帧（:185），不进日志
"""

import asyncio
import hashlib
import logging
import sys
from collections.abc import Callable

import pytest

from connector_app.providers.lark_ws import (
    CONN_ID_HASH_HEX_CHARS,
    CONN_ID_HASH_PREFIX,
    CONNECTED_LOG_PREFIX,
    DISCONNECTED_LOG_PREFIX,
    REDACTED_URL_QUERY,
    SDK_LOG_LEVEL,
    LarkLongConnection,
    _move_sdk_logs_off_stdout,
    conn_id_digest,
)
from connector_app.test_lark_ws import FakeLarkSdk, ImmediateLoop, sdk_logger  # noqa: F401  (fixture)

DEVICE_ID = "7400000000000000001"
BASE = "wss://msg-frontier.feishu.cn/ws/v2"
QUERY = f"?device_id={DEVICE_ID}&access_key=AK_SAMPLE&service_id=33554678&ticket=TK_SAMPLE"
SECRETS = ("AK_SAMPLE", "TK_SAMPLE", DEVICE_ID, "33554678")
HASHED = f"[conn_id={conn_id_digest(DEVICE_ID)}]"


def fmt_log(fmt: str, *args: object, conn_id: str = DEVICE_ID) -> str:
    """1.7.2 ``Client._fmt_log`` 的原样复刻（:454-459）。"""
    log = fmt.format(*args)
    if conn_id != "":
        log += f" [conn_id={conn_id}]"
    return log


def run_with_sdk_emitting(monkeypatch: pytest.MonkeyPatch, emit: Callable[[logging.Logger], None]) -> None:
    """按 _run 的真实顺序：import → 我们的配置 → 构造 Client（它会动 logger）→ start 里 SDK 打日志。"""
    fake = FakeLarkSdk()
    fake.ws.Client.start = lambda _client: emit(logging.getLogger("Lark"))
    monkeypatch.setitem(sys.modules, "lark_oapi", fake)
    LarkLongConnection(
        app_id="cli_app",
        app_secret="app-secret",
        loop=ImmediateLoop(),  # type: ignore[arg-type]
        on_event=lambda payload: None,
        on_error=lambda code: None,
    )._run()


def assert_no_secrets(err: str) -> None:
    for value in SECRETS:
        assert value not in err
    assert "device_id=" not in err


def test_the_digest_is_h_plus_the_first_8_hex_of_sha256() -> None:
    expected = hashlib.sha256(DEVICE_ID.encode("utf-8")).hexdigest()[:8]
    assert conn_id_digest(DEVICE_ID) == f"h:{expected}"
    assert (CONN_ID_HASH_PREFIX, CONN_ID_HASH_HEX_CHARS) == ("h:", 8)


@pytest.mark.parametrize("prefix", [CONNECTED_LOG_PREFIX, DISCONNECTED_LOG_PREFIX])
def test_the_connection_url_loses_its_query_and_the_conn_id_is_hashed(
    prefix: str,
    monkeypatch,
    sdk_logger,  # noqa: F811
    capfd,
) -> None:
    run_with_sdk_emitting(monkeypatch, lambda logger: logger.info(fmt_log(prefix + "{}", BASE + QUERY)))
    err = capfd.readouterr().err
    assert_no_secrets(err)
    assert f"{prefix}{BASE}{REDACTED_URL_QUERY} {HASHED}" in err


def test_one_connection_hashes_to_the_same_id_across_records(monkeypatch, sdk_logger, capfd) -> None:  # noqa: F811
    def emit(logger: logging.Logger) -> None:
        logger.info(fmt_log("connected to {}", BASE + QUERY))
        logger.info(fmt_log("trying to reconnect for the {} time", "1st"))
        logger.error(fmt_log("connect failed, err: {}", f"InvalidURI {BASE + QUERY}"))

    run_with_sdk_emitting(monkeypatch, emit)
    err = capfd.readouterr().err
    assert_no_secrets(err)
    assert err.count(HASHED) == 3
    assert f"trying to reconnect for the 1st time {HASHED}" in err


def test_percent_style_args_and_a_fragment_are_redacted_too(monkeypatch, sdk_logger, capfd) -> None:  # noqa: F811
    url = f"{BASE}{QUERY}#frag-TK_SAMPLE"
    run_with_sdk_emitting(
        monkeypatch, lambda logger: logger.info("%s%s [conn_id=%s]", CONNECTED_LOG_PREFIX, url, DEVICE_ID)
    )
    err = capfd.readouterr().err
    assert_no_secrets(err)
    assert f"{CONNECTED_LOG_PREFIX}{BASE}{REDACTED_URL_QUERY} {HASHED}" in err


def test_a_fragment_without_a_query_is_cut_as_well(monkeypatch, sdk_logger, capfd) -> None:  # noqa: F811
    run_with_sdk_emitting(monkeypatch, lambda logger: logger.info(fmt_log("connected to {}", f"{BASE}#TK_SAMPLE")))
    err = capfd.readouterr().err
    assert "TK_SAMPLE" not in err
    assert f"{CONNECTED_LOG_PREFIX}{BASE}{REDACTED_URL_QUERY} {HASHED}" in err


def test_a_url_without_a_query_passes_through_unchanged(monkeypatch, sdk_logger, capfd) -> None:  # noqa: F811
    line = fmt_log("disconnected to {}", BASE, conn_id="")
    run_with_sdk_emitting(monkeypatch, lambda logger: logger.info(line))
    err = capfd.readouterr().err
    assert line in err
    assert REDACTED_URL_QUERY not in err


def test_the_real_sdk_lines_are_redacted(sdk_logger, capfd) -> None:  # noqa: F811
    """真实 1.7.2：构造 Client 后再套一次配置（同 _run），由 SDK 自己的 ``_disconnect`` / ``_fmt_log`` 打出。"""
    lark = pytest.importorskip("lark_oapi")
    _move_sdk_logs_off_stdout()
    client = lark.ws.Client("cli_app", "app-secret", log_level=getattr(lark.LogLevel, SDK_LOG_LEVEL))
    _move_sdk_logs_off_stdout()

    class OpenConnection:
        async def close(self) -> None:
            return None

    client._conn = OpenConnection()
    client._conn_url = BASE + QUERY
    client._conn_id = DEVICE_ID
    client._service_id = "33554678"
    sdk_logger.info(client._fmt_log("connected to {}", BASE + QUERY))
    asyncio.new_event_loop().run_until_complete(client._disconnect())
    out, err = capfd.readouterr()
    assert_no_secrets(err + out)
    assert f"{CONNECTED_LOG_PREFIX}{BASE}{REDACTED_URL_QUERY} {HASHED}" in err
    assert f"{DISCONNECTED_LOG_PREFIX}{BASE}{REDACTED_URL_QUERY} {HASHED}" in err
