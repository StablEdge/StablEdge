"""宿主下发的团队快照。字段与 ``src-tauri/src/team/runtime.rs`` 的 ``TeamTurnContext`` 一致。"""

from __future__ import annotations

import time
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.agent.team.constants import ROUND_STARTED_KEY


class TeamRoleSnapshot(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=1)
    name: str = Field(min_length=1)
    description: str = ""
    capability: Literal["readonly", "operable"]
    # None 表示跟随模型槽位。
    model: str | None = None
    tools: list[str] = Field(default_factory=list)
    role_prompt: str = ""


class TeamTurnContext(BaseModel):
    model_config = ConfigDict(extra="forbid")

    team_id: str = Field(min_length=1)
    team_name: str = Field(min_length=1)
    budget_tokens: int = Field(ge=0)
    lead: TeamRoleSnapshot
    members: list[TeamRoleSnapshot] = Field(min_length=1)
    # 用户 @ 了成员时，这一轮直接交给他们，按 @ 的先后。
    direct_member_ids: list[str] = Field(default_factory=list)
    # 这间办公室换过几次项目；成员按它比对自己上次见到的项目。
    workspace_epoch: int = Field(default=0, ge=0)
    # 上一轮之后换过项目，负责人这一轮要知道之前的文件结果不再作依据。
    workspace_changed: bool = False

    @model_validator(mode="after")
    def validate_direct_members(self) -> TeamTurnContext:
        if any(self.member(member_id) is None for member_id in self.direct_member_ids):
            raise ValueError("direct_member_ids has someone outside the team")
        return self

    def member(self, member_id: str) -> TeamRoleSnapshot | None:
        return next((m for m in self.members if m.id == member_id), None)

    def to_state(self, user_text: str) -> dict:
        """放进 AgentState 的形态。用户 @ 成员时带上原话，成员拿到的就是用户本人说的。

        ``round_started_at`` 是这一轮开始的时刻，预算从这里起算；不进提示词。
        """
        return {
            **self.model_dump(),
            "direct_task": user_text if self.direct_member_ids else "",
            ROUND_STARTED_KEY: time.time(),
        }
