"""invocation 用进程内种子初始化字符估算校准（token_calibration）：跨轮沿用、按模型隔离、无种子退回默认。"""

from __future__ import annotations

import pytest

from app.agent.context import token_calibration as tc
from app.agent.context.config import TOKEN_ESTIMATE_DEFAULT_RATIO, TOKEN_ESTIMATE_STATE_KEY
from app.api.agent.invocation import prepare_invocation
from app.api.agent.test_invocation_cache_boundary import MessageRequest
from app.api.agent.test_invocation_cache_boundary import _isolate_prepare_invocation as _isolate  # noqa: F401

THREAD = "thread-seed"
SEEDED_RATIO = 2.6


@pytest.fixture(autouse=True)
def _clean_seeds():
    tc.clear_seeds()
    yield
    tc.clear_seeds()


async def _initial_state(thread_id: str) -> dict:
    invocation = await prepare_invocation(MessageRequest(thread_id=thread_id, content="继续"))
    return invocation.initial_state


@pytest.mark.asyncio
async def test_seed_from_the_previous_turn_initialises_the_state() -> None:
    record = {tc.CALIBRATION_MODEL: "test-model", tc.CALIBRATION_RATIO: SEEDED_RATIO, tc.CALIBRATION_SAMPLES: 3}
    tc._remember_seed(THREAD, "test-model", record)
    state = await _initial_state(THREAD)
    assert state[TOKEN_ESTIMATE_STATE_KEY] == record
    assert tc.calibrated_ratio(state, "test-model") == SEEDED_RATIO


@pytest.mark.asyncio
async def test_no_seed_or_other_model_falls_back_to_default() -> None:
    tc._remember_seed(THREAD, "other-model", {tc.CALIBRATION_MODEL: "other-model", tc.CALIBRATION_RATIO: 3.0})
    state = await _initial_state(THREAD)
    assert state[TOKEN_ESTIMATE_STATE_KEY] == {}
    assert tc.calibrated_ratio(state, "test-model") == TOKEN_ESTIMATE_DEFAULT_RATIO
