import asyncio

import pytest

from app.agent.services import card_timeouts
from app.agent.services.card_timeouts import (
    CARD_CATEGORY_ASK_USER,
    CARD_CATEGORY_SHELL,
    normalize_untimed_categories,
    release_untimed,
    start_deadline,
    wait_answered,
)
from app.config import config


@pytest.fixture(autouse=True)
def _reset_untimed():
    previous = list(config.untimed_card_categories)
    config.untimed_card_categories = []
    yield
    config.untimed_card_categories = previous
    card_timeouts._live.clear()


def test_normalize_keeps_known_categories_in_fixed_order():
    assert normalize_untimed_categories(["ask_user", "bogus", "shell", "shell"]) == ["shell", "ask_user"]
    assert normalize_untimed_categories("shell") == []
    assert normalize_untimed_categories(None) == []


@pytest.mark.asyncio
async def test_timed_card_times_out():
    deadline = start_deadline(CARD_CATEGORY_SHELL, 0.05)
    assert deadline.timeout_seconds >= 0
    assert await wait_answered(asyncio.Event(), deadline) is False
    assert deadline not in card_timeouts._live


@pytest.mark.asyncio
async def test_untimed_category_waits_until_answered():
    config.untimed_card_categories = [CARD_CATEGORY_ASK_USER]
    answered = asyncio.Event()
    deadline = start_deadline(CARD_CATEGORY_ASK_USER, 0.01)
    assert deadline.deadline is None
    assert deadline.timeout_seconds == 0
    asyncio.get_running_loop().call_later(0.05, answered.set)
    assert await wait_answered(answered, deadline) is True


@pytest.mark.asyncio
async def test_release_untimed_lifts_deadline_of_waiting_card():
    answered = asyncio.Event()
    deadline = start_deadline(CARD_CATEGORY_SHELL, 0.1)
    other = start_deadline(CARD_CATEGORY_ASK_USER, 0.1)
    waiter = asyncio.ensure_future(wait_answered(answered, deadline))
    await asyncio.sleep(0.01)
    assert release_untimed([CARD_CATEGORY_SHELL]) == 1
    assert other.deadline is not None
    await asyncio.sleep(0.2)
    assert not waiter.done()
    answered.set()
    assert await waiter is True
