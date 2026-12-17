from __future__ import annotations

import json
import sqlite3
from pathlib import Path

import pytest

from app.agent.context.usage_log import USAGE_DB_FILE
from app.agent.team.budget import budget_status, spent_tokens
from app.agent.team.conftest import OFFICE_THREAD, FakeHost
from app.agent.team.constants import ROUND_STARTED_KEY
from app.agent.team.member_run import member_thread_id
from app.agent.team.wait_tool import create_team_wait_tool
from app.config import config

STARTED = 1_000.0


def _team(budget: int) -> dict:
    return {
        "budget_tokens": budget,
        ROUND_STARTED_KEY: STARTED,
        "lead": {"id": "lead", "name": "组长"},
        "members": [{"id": "reader", "name": "读者"}],
    }


@pytest.fixture
def usage_db(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setattr(config, "user_root", str(tmp_path))
    db = tmp_path / USAGE_DB_FILE
    conn = sqlite3.connect(db)
    conn.execute("CREATE TABLE llm_call_usage (ts REAL, thread_id TEXT, context_tokens INTEGER)")
    conn.executemany(
        "INSERT INTO llm_call_usage VALUES (?, ?, ?)",
        [
            (STARTED - 1, OFFICE_THREAD, 900),
            (STARTED + 1, OFFICE_THREAD, 300),
            (STARTED + 2, member_thread_id(OFFICE_THREAD, "reader"), 500),
            (STARTED + 3, "other-thread", 4_000),
        ],
    )
    conn.commit()
    conn.close()
    return db


@pytest.mark.asyncio
async def test_round_spend_counts_lead_and_members_since_the_round_started(usage_db: Path) -> None:
    assert await spent_tokens(_team(0), OFFICE_THREAD) == 800
    assert await budget_status(_team(0), OFFICE_THREAD) is None
    assert await budget_status(_team(1_000), OFFICE_THREAD) is None
    assert await budget_status(_team(800), OFFICE_THREAD) == {"spent": 800, "limit": 800}


@pytest.mark.asyncio
async def test_missing_usage_db_never_blocks(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(config, "user_root", str(tmp_path))
    assert await budget_status(_team(1), OFFICE_THREAD) is None


@pytest.mark.asyncio
async def test_wait_tells_the_lead_to_wrap_up_when_over_budget(usage_db: Path, office: FakeHost) -> None:
    out = json.loads(await create_team_wait_tool().ainvoke({"seconds": 10}, config={"metadata": {"team": _team(500)}}))
    assert out["budget"] == {"spent": 800, "limit": 500}
    assert "超过团队预算 500" in out["note"]
