"""对话中途由系统生成的消息（方案 §4.3 后四项、§11 第四期）。

Harness 的 todo 指针与验收整改、后台子代理结论、插件校验重试都在这里成形：没有
``<definition-body>``，正文写进 foot 的对应键，环境变化（任务说明书、待办进度）写进 head，
且只写模型此刻还没看到的值。这些消息只在当轮存在、不落库，下一条用户消息按历史里的
definitionState 照常补发。

团队、任务画布与子图不走分段管线：没有"无 body 即系统生成"的约定，退回带标记的纯文本。
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from app.agent.prompts.definition import (
    SEEN_STATE_KEY,
    advance_seen,
    compose_message,
    decide_head,
    remember_head_values,
)

# foot 键名只在 definition_keys 定义一次；这里同名转出，生成系统消息的调用方从一处取键名与 system_message。
from app.agent.prompts.definition_keys import FOOT_CONTEXT_RESET as FOOT_CONTEXT_RESET
from app.agent.prompts.definition_keys import FOOT_FORK as FOOT_FORK
from app.agent.prompts.definition_keys import FOOT_HARNESS as FOOT_HARNESS
from app.agent.prompts.definition_keys import FOOT_PLUGIN_GUARD as FOOT_PLUGIN_GUARD
from app.agent.prompts.definition_keys import FOOT_SUBAGENT_QUESTION as FOOT_SUBAGENT_QUESTION
from app.agent.prompts.definition_keys import FOOT_SUBAGENT_RESULTS as FOOT_SUBAGENT_RESULTS
from app.agent.prompts.definition_keys import FOOT_SUBAGENT_STEER as FOOT_SUBAGENT_STEER
from app.agent.prompts.definition_keys import FOOT_USER_STEER as FOOT_USER_STEER
from app.primitives.messages import HumanMessage

#: 不分段时正文前的标记，让模型分得清这不是用户说的话；结论送达与分叉指令的正文自带说明。
LEGACY_LABELS: Mapping[str, str] = {
    FOOT_HARNESS: "[System orchestration]",
    FOOT_PLUGIN_GUARD: "[System plugin check]",
    FOOT_SUBAGENT_STEER: "[Mid-run addition]",
    FOOT_USER_STEER: "[Mid-run interjection]",
    FOOT_SUBAGENT_QUESTION: "[Subagent question]",
}


def legacy_system_text(key: str, text: str, head: Mapping[str, str | None] | None = None) -> str:
    """不分段管线里的同一条消息：head 的取值按段落放在正文前。

    带 *head* 的只有 `system_message` 的不分段分支：不走分段管线的对话（团队、任务画布、子图）跑 Harness 时 state 里没有 seen，
    todo 指针仍要带上说明书与进度（`test_outside_the_definition_pipeline_...` 覆盖）；直接调用的
    分叉指令与续跑说明不带 head。
    """
    label = LEGACY_LABELS.get(key)
    parts = [value.strip() for value in (head or {}).values() if value and value.strip()]
    parts.append(f"{label} {text}" if label else text)
    return "\n\n".join(parts)


def system_message(
    state: Mapping[str, Any],
    key: str,
    text: str,
    head: Mapping[str, str | None] | None = None,
    *,
    protocol_declared: bool = False,
) -> tuple[HumanMessage, dict[str, Any]]:
    """返回消息与要并进 state 的更新（推进后的"模型已看到的值"与各键当前取值）。

    *head* 是这些键现在的值；与模型已看到的相同就不写，``None`` 或空表示已不存在。
    取值记进 ``HEAD_VALUES_STATE_KEY``，压缩丢掉这条消息后据此补发（如 Harness 写的 task）。
    *protocol_declared* 表示沿用的 system 写了分段说明（如分叉子图沿用父 system）：没有 seen
    也按分段写 foot，与同一 system 下的其它系统消息同形；head 无从比较，不写。
    """
    seen = state.get(SEEN_STATE_KEY)
    if not isinstance(seen, Mapping):
        if protocol_declared:
            return HumanMessage(content=compose_message(foot={key: text})), {}
        return HumanMessage(content=legacy_system_text(key, text, head)), {}
    decision = decide_head(head or {}, seen)
    message = HumanMessage(content=compose_message(head=decision.entries, foot={key: text}))
    update = remember_head_values(state, head or {})
    if decision.entries:
        update[SEEN_STATE_KEY] = advance_seen(seen, decision.state)
    return message, update
