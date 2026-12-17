"""Built-in companion Hook for self-improvement reminders and evidence."""

from __future__ import annotations

import hashlib

from app.agent.services.review_evidence import build_review_evidence
from app.hooks.contracts import (
    ContextPatch,
    EvidenceCandidate,
    EvidenceItem,
    HookEvent,
    HookEventKind,
    HookResult,
    NoOp,
)
from app.hooks.registry import HookManifest, RegisteredHook
from app.primitives.messages import HumanMessage

SELF_IMPROVEMENT_HOOK_ID = "self-improvement"
SELF_IMPROVEMENT_EVIDENCE_KIND = "self-improvement.review-evidence"

_BOOTSTRAP_REMINDER = """<self_improvement_reminder>
完成任务后，仅在存在用户纠正、重复失败或已验证且可复用的做法时考虑经验复盘。
不要保存密钥、个人敏感信息、临时日志、一次性错误或未经验证的推测。
任何 Memory 或规则写入仍需经过现有审批。
</self_improvement_reminder>"""


async def _handle_self_improvement(
    event: HookEvent,
) -> tuple[HookResult, ...]:
    if event.kind == HookEventKind.AGENT_BOOTSTRAP:
        return (ContextPatch(content=_BOOTSTRAP_REMINDER),)
    if event.kind != HookEventKind.SESSION_FINALIZED:
        return (NoOp(),)

    evidence = build_review_evidence(
        [HumanMessage(content=text) for text in event.user_messages],
        [result.model_dump(mode="python") for result in event.tool_results],
    )
    if evidence is None:
        return (NoOp(),)
    return (
        EvidenceCandidate(
            kind=SELF_IMPROVEMENT_EVIDENCE_KIND,
            items=tuple(
                EvidenceItem(category=category, text=text)
                for category, values in (
                    ("user_corrections", evidence.user_corrections),
                    ("repeated_failures", evidence.repeated_failures),
                    ("verified_outcomes", evidence.verified_outcomes),
                )
                for text in values
            ),
        ),
    )


def create_self_improvement_hook() -> RegisteredHook:
    return RegisteredHook(
        manifest=HookManifest(
            hook_id=SELF_IMPROVEMENT_HOOK_ID,
            version="1",
            events=(
                HookEventKind.AGENT_BOOTSTRAP,
                HookEventKind.SESSION_FINALIZED,
            ),
            fingerprint=hashlib.sha256(b"builtin:self-improvement:v1").hexdigest(),
        ),
        handler=_handle_self_improvement,
        enabled=True,
    )
