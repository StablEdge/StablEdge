import asyncio

import pytest

from app.tools.delegate_cancel import (
    SubagentCancelled,
    await_subagent_task,
    cancel_subagent,
)


async def _forever():
    await asyncio.sleep(3600)


@pytest.mark.asyncio
async def test_user_cancel_stops_only_the_subagent_task():
    run = asyncio.create_task(_forever())
    waiter = asyncio.create_task(await_subagent_task("t1", "w1", run))
    await asyncio.sleep(0)

    assert cancel_subagent("t1", "w1") == "cancelled"
    with pytest.raises(SubagentCancelled):
        await waiter
    assert run.cancelled()
    assert cancel_subagent("t1", "w1") == "not_running"


@pytest.mark.asyncio
async def test_turn_cancel_still_propagates_as_cancelled_error():
    run = asyncio.create_task(_forever())
    waiter = asyncio.create_task(await_subagent_task("t1", "w2", run))
    await asyncio.sleep(0)

    waiter.cancel()
    with pytest.raises(asyncio.CancelledError):
        await waiter
    assert cancel_subagent("t1", "w2") == "not_running"


@pytest.mark.asyncio
async def test_user_cancel_during_turn_cancel_is_not_swallowed():
    run = asyncio.create_task(_forever())
    waiter = asyncio.create_task(await_subagent_task("t1", "w3", run))
    await asyncio.sleep(0)

    cancel_subagent("t1", "w3")
    waiter.cancel()
    with pytest.raises(asyncio.CancelledError):
        await waiter


@pytest.mark.asyncio
async def test_finished_subagent_returns_result_and_unregisters():
    async def _answer():
        return {"answer": "ok"}

    run = asyncio.create_task(_answer())
    assert await await_subagent_task("t1", "w4", run) == {"answer": "ok"}
    assert cancel_subagent("t1", "w4") == "not_running"


def test_unknown_worker_is_not_running():
    assert cancel_subagent("missing", "missing") == "not_running"
