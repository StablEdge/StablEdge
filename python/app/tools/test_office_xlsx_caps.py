"""xlsx 能力位（附录 A.8）：工具说明和 op 校验按 worker 上报过滤；对话热路径不等探测。"""

from __future__ import annotations

import asyncio
from collections.abc import Iterator
from unittest.mock import AsyncMock, patch

import pytest

from app.office_xlsx.capabilities import (
    current_xlsx_capabilities,
    parse_xlsx_capabilities,
    refresh_xlsx_capabilities,
    reset_xlsx_capabilities,
    xlsx_capabilities_known,
)
from app.office_xlsx.constants import (
    ROUTE_XLSX_CAPS,
    XLSX_CAPS_RETRY_BACKOFF_SECONDS,
    XLSX_CAPS_TIMEOUT_SECONDS,
    XLSX_OP_INSERT_IMAGE,
    XLSX_OP_INSERT_ROWS,
    XLSX_OP_KINDS,
    XLSX_POLISH_OP_KINDS,
    XLSX_WHOLE_OP_KINDS,
)
from app.office_xlsx.description import xlsx_ops_description
from app.security_proxy.office import OfficeMixin
from app.tools import office_tool
from app.tools.office_xlsx_tool import probe_xlsx_caps_in_background, refresh_xlsx_caps, validate_xlsx_change_set

_PROXY_TARGET = "app.tools.office_xlsx_tool._proxy"
_CLOCK_TARGET = "app.office_xlsx.capabilities._clock"
# 说明里写了的 op（批 4 只给 Agent 说插图，其余是界面操作用的）。
_DESCRIBED = XLSX_OP_KINDS - (XLSX_POLISH_OP_KINDS - {XLSX_OP_INSERT_IMAGE})
_FULL = {"path_save": True, "ops": sorted(XLSX_OP_KINDS)}
_INSERT_ROWS = {"kind": XLSX_OP_INSERT_ROWS, "sheet_id": "1", "start_row": 2, "count": 1}


def _listed(description: str) -> set[str]:
    return {kind for kind in XLSX_OP_KINDS if f"{kind}{{" in description}


def _host(**fetch: object) -> AsyncMock:
    proxy = AsyncMock()
    proxy.office_xlsx_capabilities = AsyncMock(**fetch)
    return proxy


async def _let_probe_start() -> None:
    for _ in range(5):
        await asyncio.sleep(0)


@pytest.fixture(autouse=True)
def _fresh_caps() -> Iterator[None]:
    reset_xlsx_capabilities()
    description = office_tool.office.description
    yield
    reset_xlsx_capabilities()
    office_tool.office.description = description


def test_path_save_false_lists_only_whole_path_ops() -> None:
    assert current_xlsx_capabilities().path_save is False
    assert _listed(xlsx_ops_description(current_xlsx_capabilities().ops)) == set(XLSX_WHOLE_OP_KINDS)
    assert _listed(office_tool.office.description) == set(XLSX_WHOLE_OP_KINDS)
    assert "rows/cols:" not in office_tool.office.description


def test_path_save_true_lists_every_described_op() -> None:
    description = xlsx_ops_description(XLSX_OP_KINDS)

    assert _listed(description) == _DESCRIBED
    assert "rows/cols:" in description
    assert "xlsx_set_range_values{sheet_id,range,values}" in description


def test_host_kinds_unknown_to_sidecar_are_dropped() -> None:
    caps = parse_xlsx_capabilities({"path_save": True, "ops": [XLSX_OP_INSERT_ROWS, "xlsx_from_the_future"]})

    assert caps.ops == frozenset({XLSX_OP_INSERT_ROWS})


@pytest.mark.parametrize("raw", [None, [], {"path_save": "yes", "ops": []}, {"path_save": True, "ops": [1]}])
@pytest.mark.asyncio
async def test_bad_or_failed_answer_is_not_cached(raw: object) -> None:
    assert await refresh_xlsx_capabilities(AsyncMock(return_value=raw), 1.0) is False
    assert await refresh_xlsx_capabilities(AsyncMock(side_effect=OSError("host down")), 1.0) is False
    assert xlsx_capabilities_known() is False
    assert current_xlsx_capabilities().ops == XLSX_WHOLE_OP_KINDS


@pytest.mark.asyncio
async def test_validation_follows_capability_bit() -> None:
    with pytest.raises(ValueError, match="OFFICE_OP_UNSUPPORTED"):
        validate_xlsx_change_set({"ops": [_INSERT_ROWS]})

    assert await refresh_xlsx_capabilities(AsyncMock(return_value=_FULL), 1.0) is True
    assert validate_xlsx_change_set({"ops": [_INSERT_ROWS]})["ops"] == [_INSERT_ROWS]


@pytest.mark.asyncio
async def test_hot_path_never_waits_for_a_hanging_probe_and_runs_one_at_a_time() -> None:
    gate = asyncio.Event()

    async def hang() -> dict:
        await gate.wait()
        return _FULL

    proxy = _host(side_effect=hang)
    with patch(_PROXY_TARGET, return_value=proxy):
        assert office_tool.sync_office_xlsx_capabilities() is False
        await _let_probe_start()
        assert office_tool.sync_office_xlsx_capabilities() is False
        assert probe_xlsx_caps_in_background() is False
        assert proxy.office_xlsx_capabilities.call_count == 1
        assert _listed(office_tool.office.description) == set(XLSX_WHOLE_OP_KINDS)

        gate.set()
        await refresh_xlsx_caps()  # 写 xlsx 的路径等在跑的那次，不另发请求

        # 下一轮：说明换成全量，调用方据此重编图；之后不再问。
        assert office_tool.sync_office_xlsx_capabilities() is True
        assert office_tool.sync_office_xlsx_capabilities() is False
    assert proxy.office_xlsx_capabilities.call_count == 1
    assert _listed(office_tool.office.description) == _DESCRIBED


@pytest.mark.asyncio
async def test_failed_probe_backs_off_before_asking_again() -> None:
    now = [1000.0]
    proxy = _host(side_effect=OSError("worker missing"))
    with patch(_PROXY_TARGET, return_value=proxy), patch(_CLOCK_TARGET, side_effect=lambda: now[0]):
        assert probe_xlsx_caps_in_background() is True
        await refresh_xlsx_caps()
        assert proxy.office_xlsx_capabilities.call_count == 1

        now[0] += XLSX_CAPS_RETRY_BACKOFF_SECONDS - 1
        assert office_tool.sync_office_xlsx_capabilities() is False
        assert probe_xlsx_caps_in_background() is False
        await refresh_xlsx_caps()
        assert proxy.office_xlsx_capabilities.call_count == 1

        now[0] += 1
        assert probe_xlsx_caps_in_background() is True
        await refresh_xlsx_caps()
        assert proxy.office_xlsx_capabilities.call_count == 2
    assert _listed(office_tool.office.description) == set(XLSX_WHOLE_OP_KINDS)


@pytest.mark.asyncio
async def test_host_reporting_false_is_cached_and_keeps_description() -> None:
    proxy = _host(return_value={"path_save": False, "ops": sorted(XLSX_WHOLE_OP_KINDS)})
    with patch(_PROXY_TARGET, return_value=proxy):
        assert probe_xlsx_caps_in_background() is True
        await refresh_xlsx_caps()
        assert office_tool.sync_office_xlsx_capabilities() is False
        assert probe_xlsx_caps_in_background() is False

    assert xlsx_capabilities_known() is True
    proxy.office_xlsx_capabilities.assert_awaited_once()
    assert _listed(office_tool.office.description) == set(XLSX_WHOLE_OP_KINDS)


@pytest.mark.asyncio
async def test_proxy_posts_to_caps_route() -> None:
    mixin = OfficeMixin()
    post = AsyncMock(return_value={"path_save": False, "ops": []})
    mixin._post_json = post  # type: ignore[attr-defined]

    await mixin.office_xlsx_capabilities()

    post.assert_awaited_once_with(ROUTE_XLSX_CAPS, {}, XLSX_CAPS_TIMEOUT_SECONDS)
