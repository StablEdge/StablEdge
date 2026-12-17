"""轮次入口的缓存边界预检（自 `invocation.py` 拆出）：模式签名、模型配置指纹、本轮要推进 epoch 的原因。

这里只做判定，不读宿主、不推进 epoch：取值由 `prepare_invocation()` 传入，得到的原因仍由它交给
`cache_boundary_coordinator.preflight_epoch` 合并成一次自增。
"""

from __future__ import annotations

from typing import Any

from app.agent.context.cache_boundary_read import HostCacheBoundary
from app.agent.context.cache_metadata import fingerprint
from app.agent.services.mode_policy import MODE_CHAT, MODE_PLAN
from app.agent.team.constants import TEAM_MODE_SIGNATURE

from .contracts import MessageRequest


def resolved_mode_signature(
    *, chat_mode: str, harness: bool, task_builder: bool, focus: bool = False, team: bool = False
) -> str:
    """Return the server-resolved cache mode signature persisted by the Host."""
    if task_builder:
        return "agent:task_builder"
    if chat_mode == MODE_CHAT:
        return MODE_CHAT
    if chat_mode == MODE_PLAN:
        return MODE_PLAN
    if team:
        return TEAM_MODE_SIGNATURE
    if focus:
        return "agent:focus"
    return "agent:complex" if harness else "agent:lite"


#: 前端模式切换写进 `cache_boundary_pending` 的原因（`threadModeAction`）。
MODE_SWITCH_BOUNDARY_REASON = "mode_switch"
#: 周期内互相切换不推进 epoch 的模式签名。Complex 进出由 `harness` 开新周期；专注模式的说明写在 system 里。
ABSORBED_MODE_SIGNATURES = frozenset({"chat", "agent:lite", "agent:complex"})


def turn_model_config_fingerprint(
    thread_id: str,
    model_config: dict[str, str],
    *,
    definition_enabled: bool,
    project_instruction_bundle_fp: str,
    hook_context_patches: list[str],
    hook_run_records: list[dict[str, Any]],
) -> str:
    """本轮模型配置的指纹；与上一轮不同即形成 `model_config_changed` 边界。"""
    model_config_inputs: dict[str, Any] = {"namespace": thread_id, "slots": model_config}
    if not definition_enabled:
        # 这两条管线的项目指令与 hook 补丁在 system 里，变化必须在首次 LLM 调用前形成边界；
        # 分段管线里它们在快照段或 head，周期内不改 system。
        model_config_inputs["project_instructions"] = project_instruction_bundle_fp
        model_config_inputs["hook_bootstrap"] = {
            "patches": hook_context_patches,
            "runs": [
                {
                    "hook_id": record["hook_id"],
                    "result_code": record["result_code"],
                    "payload_hash": record["payload_hash"],
                }
                for record in hook_run_records
            ],
        }
    return fingerprint(model_config_inputs)


def preflight_boundary_reasons(
    req: MessageRequest,
    host_boundary: HostCacheBoundary,
    *,
    in_cycle: bool,
    harness_resume: bool,
    mode_signature: str,
    model_config_fingerprint: str,
    previous_structure_fingerprint: str,
) -> list[str]:
    """首次 LLM 调用前就能判定的边界原因，按固定顺序列出；空列表表示本轮沿用当前 epoch。

    `in_cycle`：本轮沿用已有的上下文周期；`harness_resume`：本轮在续跑 Harness 任务。
    """
    host_cache_state, host_pending_boundary = host_boundary.state, host_boundary.pending
    previous_mode_signature = str(host_cache_state.get("mode_signature") or req.mode_signature or "")
    pending_mode_switch = host_pending_boundary.get("reason") == MODE_SWITCH_BOUNDARY_REASON
    mode_switch = bool(req.mode_boundary) or pending_mode_switch
    # 周期内在 Chat 与 Agent 之间切换：system 与工具列表沿用周期起点，切换写进 head 的 mode 键，
    # 前端为切换打的边界标记都不推进 epoch（方案 §7、§8.2）。
    mode_switch_absorbed = (
        in_cycle
        and {
            previous_mode_signature or mode_signature,
            mode_signature,
        }
        <= ABSORBED_MODE_SIGNATURES
    )
    boundary_reasons: list[str] = []
    previous_model_config_fingerprint = str(
        host_cache_state.get("model_config_fingerprint") or req.previous_model_config_fingerprint or ""
    )
    if previous_model_config_fingerprint and (previous_model_config_fingerprint != model_config_fingerprint):
        boundary_reasons.append("model_config_changed")
    if harness_resume:
        boundary_reasons.append("harness_resume")
    if req.mode_boundary and not mode_switch_absorbed:
        boundary_reasons.append("explicit_mode_boundary")
    if req.history_boundary or (host_pending_boundary and not (pending_mode_switch and mode_switch_absorbed)):
        boundary_reasons.append("history_rewritten")
    if req.history and not previous_structure_fingerprint and not (mode_switch and mode_switch_absorbed):
        boundary_reasons.append("missing_structure_fingerprint")
    if previous_mode_signature and previous_mode_signature != mode_signature and not mode_switch_absorbed:
        boundary_reasons.append("mode_signature_changed")
    return boundary_reasons
