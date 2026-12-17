"""Deterministic, bounded dispatcher for independent Hook handlers."""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
from dataclasses import dataclass
from time import perf_counter

from app.hooks.boundary import HookBoundaryViolation, enter_hook, exit_hook, scrub_hook_results
from app.hooks.contracts import (
    AuditRecord,
    ContextPatch,
    EvidenceCandidate,
    HookEvent,
    HookResult,
    HookRunRecord,
    NoOp,
)
from app.hooks.registry import HookRegistry

logger = logging.getLogger(__name__)

HOOK_HANDLER_TIMEOUT_SECONDS = 5.0
HOOK_EVENT_TIMEOUT_SECONDS = 15.0
HOOK_MAX_HANDLERS_PER_EVENT = 8
_HOOK_RESULT_TYPES = (
    ContextPatch,
    EvidenceCandidate,
    AuditRecord,
    NoOp,
)


@dataclass(frozen=True, slots=True)
class HookDispatchResult:
    context_patches: tuple[ContextPatch, ...]
    evidence_candidates: tuple[EvidenceCandidate, ...]
    runs: tuple[HookRunRecord, ...]
    #: 同一批补丁按 hook 分组，顺序即执行顺序（优先级）；分段管线据此给每个 hook 单独一个 head 键。
    patches_by_hook: tuple[tuple[str, tuple[ContextPatch, ...]], ...] = ()


def _payload_hash(results: tuple[HookResult, ...]) -> str:
    if not results:
        return ""
    payload = [result.model_dump(mode="json") for result in results]
    encoded = json.dumps(payload, ensure_ascii=False, sort_keys=True).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()[:12]


async def dispatch_hook_event(
    registry: HookRegistry,
    event: HookEvent,
) -> HookDispatchResult:
    patches: list[ContextPatch] = []
    by_hook: list[tuple[str, tuple[ContextPatch, ...]]] = []
    candidates: list[EvidenceCandidate] = []
    runs: list[HookRunRecord] = []
    event_started = perf_counter()

    for hook in registry.for_event(event.kind)[:HOOK_MAX_HANDLERS_PER_EVENT]:
        started = perf_counter()
        result_code = "completed"
        results: tuple[HookResult, ...] = ()
        remaining = HOOK_EVENT_TIMEOUT_SECONDS - (perf_counter() - event_started)
        if remaining <= 0:
            break
        boundary = enter_hook(hook.manifest.hook_id)
        try:
            results = await asyncio.wait_for(
                hook.handler(event),
                timeout=min(HOOK_HANDLER_TIMEOUT_SECONDS, remaining),
            )
            if not isinstance(results, tuple) or any(not isinstance(result, _HOOK_RESULT_TYPES) for result in results):
                raise TypeError("Hook handler returned an invalid result")
            scrub_hook_results(hook.manifest.hook_id, results)
        except asyncio.CancelledError:
            raise
        except TimeoutError:
            result_code = "timeout"
        except HookBoundaryViolation as exc:
            # 越界的 Hook 本次产出整体丢弃（fail-closed），其余 Hook 与主流程不受影响。
            result_code = "boundary_violation"
            results = ()
            logger.warning(
                "Hook boundary violation: event=%s hook=%s capability=%s",
                event.kind.value,
                hook.manifest.hook_id,
                exc.capability,
            )
        except Exception:
            result_code = "failed_closed"
            logger.warning(
                "Hook failed closed: event=%s hook=%s",
                event.kind.value,
                hook.manifest.hook_id,
                exc_info=True,
            )
        finally:
            exit_hook(boundary)

        own = tuple(result for result in results if isinstance(result, ContextPatch))
        if own:
            patches.extend(own)
            by_hook.append((hook.manifest.hook_id, own))
        candidates.extend(result for result in results if isinstance(result, EvidenceCandidate))

        runs.append(
            HookRunRecord(
                hook_id=hook.manifest.hook_id,
                event=event.kind,
                result_code=result_code,
                duration_ms=max(0, int((perf_counter() - started) * 1000)),
                payload_hash=_payload_hash(results),
            )
        )

    return HookDispatchResult(
        context_patches=tuple(patches),
        evidence_candidates=tuple(candidates),
        runs=tuple(runs),
        patches_by_hook=tuple(by_hook),
    )
