"""机器人身份后台任务：取不到时只报一次 BOT_INFO_FAILED，取到后只清自己报过的错。"""

import asyncio

from connector_app.providers import lark_constants as lc
from connector_app.providers.lark_identity import keep_bot_identity


def drive(outcomes: list[object]) -> tuple[list[str], list[str], list[float]]:
    degraded: list[str] = []
    events: list[str] = []
    slept: list[float] = []
    stopping = asyncio.Event()

    async def load() -> bool:
        outcome = outcomes.pop(0)
        if isinstance(outcome, Exception):
            raise outcome
        return bool(outcome)

    async def sleep(seconds: float) -> None:
        slept.append(seconds)
        if not outcomes:
            stopping.set()

    def degrade(code: str) -> None:
        degraded.append(code)
        events.append("degrade")

    def recover() -> None:
        events.append("recover")

    asyncio.run(keep_bot_identity(load, degrade=degrade, recover=recover, sleep=sleep, stopping=stopping))
    return degraded, events, slept


def test_success_on_the_first_try_reports_nothing() -> None:
    degraded, events, slept = drive([True])
    assert degraded == [] and events == [] and slept == []


def test_failures_degrade_once_back_off_and_recover_after_success() -> None:
    degraded, events, slept = drive([False, RuntimeError("network"), False, False, True])
    assert degraded == [lc.BOT_INFO_FAILED]
    assert events == ["degrade", "recover"]
    assert slept == [*lc.BOT_INFO_RETRY_DELAYS, lc.BOT_INFO_SLOW_RETRY_SECONDS]


def test_it_stops_retrying_when_the_connector_stops() -> None:
    degraded, events, slept = drive([False])
    assert degraded == [lc.BOT_INFO_FAILED]
    assert "recover" not in events
    assert slept == [lc.BOT_INFO_RETRY_DELAYS[0]]
