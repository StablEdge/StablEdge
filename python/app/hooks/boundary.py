"""Hook 与企业 Skill 的硬边界（边界文档 §8 / §13）。

Hook 是独立 Runtime：只能消费只读事件、只能产出 `ContextPatch / EvidenceCandidate / AuditRecord / NoOp`。
它**不得**：

- 生成 `STABLEDGE_ENCRYPTION_SKILL_V1` marker（正文由 DAB 按 Skill Tool Use 替换，Hook 没有 Tool Use）；
- 申领或复用 `skill_request_ref_uuid`（ref 只绑定单次 Skill Tool Use 的 Tool Result）；
- 触达 sealed 脚本网关 / 本机脚本密钥（脚本只在 `run_script` 工具链路里解密执行）。

实现方式是一枚 contextvar：dispatcher 执行 handler 期间把 `hook_id` 放进去，三条受保护路径入口调
`guard_not_in_hook()`；Hook 的产出再经 `scrub_hook_results()` 拒掉夹带 marker 的文本。
违规按 fail-closed 处理，只丢弃该 Hook 本次产出，不影响其他 Hook 与主流程。
"""

from __future__ import annotations

from contextvars import ContextVar, Token
from typing import Final

from app.hooks.contracts import ContextPatch, EvidenceCandidate, HookResult

HOOK_BOUNDARY_VIOLATION: Final = "HOOK_BOUNDARY_VIOLATION"
_MARKER_PREFIX: Final = "STABLEDGE_ENCRYPTION_SKILL_V1:"

active_hook_id: ContextVar[str | None] = ContextVar("active_hook_id", default=None)


class HookBoundaryViolation(RuntimeError):
    code = HOOK_BOUNDARY_VIOLATION

    def __init__(self, hook_id: str, capability: str) -> None:
        super().__init__(f"{HOOK_BOUNDARY_VIOLATION}: Hook '{hook_id}' may not use {capability}")
        self.hook_id = hook_id
        self.capability = capability


def enter_hook(hook_id: str) -> Token[str | None]:
    return active_hook_id.set(hook_id)


def exit_hook(token: Token[str | None]) -> None:
    active_hook_id.reset(token)


def current_hook_id() -> str | None:
    return active_hook_id.get()


def guard_not_in_hook(capability: str) -> None:
    """受保护能力的入口守卫：在 Hook handler 执行栈内调用即抛错。"""
    hook_id = active_hook_id.get()
    if hook_id is not None:
        raise HookBoundaryViolation(hook_id, capability)


def scrub_hook_results(hook_id: str, results: tuple[HookResult, ...]) -> None:
    """Hook 产出不得夹带 encryption marker——那会让模型把 Hook 文本当成待替换的 Skill 正文。"""
    for result in results:
        if isinstance(result, ContextPatch):
            texts: tuple[str, ...] = (result.content,)
        elif isinstance(result, EvidenceCandidate):
            texts = tuple(item.text for item in result.items) + tuple(item.category for item in result.items)
        else:
            continue
        if any(_MARKER_PREFIX in text for text in texts):
            raise HookBoundaryViolation(hook_id, "encryption marker in hook output")
