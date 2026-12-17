"""受宿主签发插件绑定约束的短 Layer-2 提示。

快照段只放绑定列表和一句话；操作规范（activation 不调 plugin_workspace、事件名逐字复制、成功判据、
写入节奏、限流码）在 plugin_workspace / plugin_worker 的 description 里（app.tools.plugin_tool_guides），
绑定变化时不必连带重发。
"""

from __future__ import annotations

import json

from app.agent.prompts.modes import ModePromptContext

# 刻意不含 ``snapshot_version``：它是宿主的快照计数器，插件每刷新一次数据就 +1，
# 而模型拿快照一律走 plugin_workspace(action="get_context")，从不需要这个数字。
# 它进过 prompt，就等于把一个高频自增的计数器焊在 system 前缀里——system_fingerprint
# 随之变化，structure_fingerprint 跟着变，整段 prompt cache 每轮作废重建。
_IDENTITY_KEYS = (
    "kind",
    "instance_id",
    "plugin_id",
    "plugin_version",
    "workspace_id",
    "skill_name",
)

PLUGIN_BINDINGS_TAG = "plugin_bindings"
KIND_SURFACE = "surface"
KIND_ACTIVATION = "activation"

PLUGIN_BINDINGS_INTRO = (
    "Host-issued bindings; never alter the identity fields. Load a plugin's skill (skill_name) before using it. "
    "Unrelated requests do not need the plugin."
)
PLUGIN_MULTI_BINDING_HINT = (
    "Several workspaces are bound: pass instance_id to plugin_workspace / plugin_worker to pick one; "
    "the default is the primary."
)
ROLE_PRIMARY = "surface, primary"
ROLE_OPEN = "surface, open"
ROLE_BACKGROUND = "activation, background"


def build_plugin_binding_section(ctx: ModePromptContext) -> str:
    """仅主管线消费 state 绑定；不借用或改写 system_prompt_override。

    周期管线的绑定在 system 快照段里，周期内的变化随用户消息 head 的 plugins 键发送。
    """
    if ctx.cycle_enabled:
        return ""
    return plugin_binding_text(ctx.state.get("plugin_bindings"))


def _role(index: int, kind: str) -> str:
    if kind != KIND_SURFACE:
        return ROLE_BACKGROUND if kind == KIND_ACTIVATION else kind
    return ROLE_PRIMARY if index == 0 else ROLE_OPEN


def plugin_binding_text(bindings: list[dict] | None) -> str:
    """首个元素是用户当前聚焦的 primary 实例。所有绑定都只列 Skill 名称，
    模型按需 skill(load) 拉取说明，正文不得进入 system prompt。
    """
    bindings = list(bindings or [])
    if not bindings:
        return ""
    lines = [f"<{PLUGIN_BINDINGS_TAG}>", PLUGIN_BINDINGS_INTRO]
    if len(bindings) > 1:
        lines.append(PLUGIN_MULTI_BINDING_HINT)
    for index, binding in enumerate(bindings):
        kind = str(binding.get("kind") or KIND_SURFACE)
        identity = {key: binding.get(key) for key in _IDENTITY_KEYS if binding.get(key) is not None or key == "kind"}
        identity["kind"] = kind
        encoded = json.dumps(identity, ensure_ascii=False, separators=(",", ":"))
        lines.append(f"- [{_role(index, kind)}] {encoded}")
    lines.append(f"</{PLUGIN_BINDINGS_TAG}>")
    return "\n".join(lines)
