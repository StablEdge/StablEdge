"""专注模式的请求 DTO 与请求 → state 转换（自 `contracts` 拆出，wire shape 不变）。

调用方继续从 `app.api.agent.contracts` 导入这些名字。
"""

from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field

# 专注模式手写 system prompt 的上限；每轮都进 system 段，太长会挤占上下文。
FOCUS_SYSTEM_PROMPT_MAX_CHARS = 8000
# 专注模式最多同时盯几个终端；与宿主终端会话上限同量级，列表每轮进 system 段。
FOCUS_TERMINALS_MAX = 16


class FocusTerminal(BaseModel):
    """专注盯着的一个应用内终端。"""

    model_config = ConfigDict(extra="forbid")

    shell_id: str = Field(min_length=1, max_length=128)
    label: str = Field(default="", max_length=200)
    # 用户开了「允许执行」：宿主已把这个终端交给本对话写入。
    writable: bool = False


class FocusContext(BaseModel):
    """专注模式的对话设定：用户盯着电脑上的画面，让 agent 按要求处理变化。"""

    model_config = ConfigDict(extra="forbid")

    # 用户为这条对话手写的 system prompt，可为空。
    system_prompt: str = Field(default="", max_length=FOCUS_SYSTEM_PROMPT_MAX_CHARS)
    terminals: list[FocusTerminal] = Field(default_factory=list, max_length=FOCUS_TERMINALS_MAX)
    # 绑了远程投送：有人在手机上跟这条对话说话，高危命令可能要等他回确认码。
    remote: bool = False


def focus_state(focus: FocusContext | None) -> dict[str, object]:
    """专注模式写进 graph state 的字段。`focus_system_prompt` 为 None = 普通对话。"""
    if focus is None:
        return {"focus_system_prompt": None, "focus_terminals": [], "focus_remote": False}
    return {
        "focus_system_prompt": focus.system_prompt,
        "focus_terminals": [t.model_dump() for t in focus.terminals],
        "focus_remote": focus.remote,
    }
