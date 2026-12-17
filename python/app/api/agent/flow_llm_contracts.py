"""Flow LLM 入口（`POST /agent/flow-llm/generate`）的请求、返回和常量。

单独成文件，让团队版记忆整理模块（记忆会话写的 `memory_maintenance_dab`）只导入这里，不导入路由，免得互相导入。

同一个地址、按**宿主编译形态**分两套参数（:func:`app.flavor.is_me_build`，宿主注入 ``STABLEDGE_FLAVOR``；
请求体里没有、也不许有能切换形态的字段）：

* 普通 Flow 节点（``purpose=flow_llm``，不带时的默认）：两种形态一样，不许带记忆整理专用的三个字段。
* 记忆整理（``purpose=memory_maintenance``）：

  - Me：必须带宿主调用编号 ``caller``、期望配置版本 ``expected_config_revision``、上游请求数上限
    ``max_upstream_attempts``（Q-554b，由本地核心检查）。
  - 团队：必须带 ``attempt_id``（就是宿主的 call_id，字符规则同 ``caller``）；Me 那三个字段只要出现在请求里就拒，
    显式写 null 也拒。
"""

from __future__ import annotations

import re
from typing import Any, Final, Literal, Self

from pydantic import BaseModel, Field, model_validator

from app.flavor import is_me_build
from app.llm.core.constants import (
    CONFIG_REVISION_PATTERN,
    MEMORY_CALLER_PATTERN,
    PURPOSE_MEMORY_MAINTENANCE,
)

#: 用量归属（`X-Usage-Purpose`）。
FLOW_LLM_PURPOSE: Final = "flow_llm"
ERR_FLOW_LLM_FAILED: Final = "FLOW_LLM_FAILED"

#: 只有 Me 的记忆整理才收的字段。
ME_MEMORY_FIELDS: Final = frozenset({"caller", "expected_config_revision", "max_upstream_attempts"})

_CALLER = re.compile(MEMORY_CALLER_PATTERN)
_REVISION = re.compile(CONFIG_REVISION_PATTERN)


class FlowLlmRequest(BaseModel):
    model_key: str = Field(min_length=1, max_length=200)
    messages: list[dict[str, Any]] = Field(min_length=1)
    params: dict[str, Any] = Field(default_factory=dict)
    #: 团队版记忆整理必带（= call_id）；别的情况可选，原样不用。
    attempt_id: str | None = Field(default=None, max_length=200)
    #: 用量用途；只许这两种，不带就是 Flow 节点。
    purpose: Literal["flow_llm", "memory_maintenance"] = FLOW_LLM_PURPOSE
    #: Me 记忆整理的宿主调用编号：只在 Me 的 `purpose=memory_maintenance` 时带、而且必须带。
    caller: str | None = None
    #: Me 记忆整理必带的期望配置版本（`sha256:` + 64 位小写十六进制）；别的情况不许带。
    expected_config_revision: str | None = None
    #: Me 记忆整理必带的上游请求数上限（正整数，不接受字符串和布尔）；别的情况不许带。
    max_upstream_attempts: int | None = Field(default=None, strict=True, ge=1)

    @model_validator(mode="after")
    def _fields_match_purpose(self) -> Self:
        if self.purpose != PURPOSE_MEMORY_MAINTENANCE:
            if any(getattr(self, name) is not None for name in ME_MEMORY_FIELDS):
                raise ValueError(
                    "caller, expected_config_revision and max_upstream_attempts are only accepted"
                    " with purpose=memory_maintenance"
                )
            return self
        if is_me_build():
            self._check_me_memory()
        else:
            self._check_team_memory()
        return self

    def _check_me_memory(self) -> None:
        if self.caller is None or not _CALLER.fullmatch(self.caller):
            raise ValueError("memory_maintenance needs a caller of 1-128 [A-Za-z0-9._:-] bytes")
        revision = self.expected_config_revision
        if revision is None or not _REVISION.fullmatch(revision):
            raise ValueError("memory_maintenance needs expected_config_revision of sha256:<64 hex>")
        if self.max_upstream_attempts is None:
            raise ValueError("memory_maintenance needs a positive max_upstream_attempts")

    def _check_team_memory(self) -> None:
        present = sorted(ME_MEMORY_FIELDS & self.model_fields_set)
        if present:
            raise ValueError(f"{', '.join(present)} are not accepted by the team build")
        if self.attempt_id is None or not _CALLER.fullmatch(self.attempt_id):
            raise ValueError("memory_maintenance needs an attempt_id of 1-128 [A-Za-z0-9._:-] bytes")


class FlowLlmResponse(BaseModel):
    content: str
    stop_reason: str | None = None
