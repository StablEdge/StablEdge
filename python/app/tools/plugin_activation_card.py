"""Q314「接入本对话」卡片（B 方案：点「接入」后从下一条消息开始生效）。

`plugin_worker` 带了 `plugin_id`、而目标插件不在本轮宿主签发的绑定里时走这里：
先调宿主 `/secure/plugin/activation/check` 拿只读判定，再复用 `ask_user` 的
`dispatch_and_wait` 弹 `input_kind=plugin_activation` 卡片（模型自己构造不出这种卡，
`ask_user` 工具的 input_kind 不收这个值）。超时分类沿用 ask_user（`CARD_CATEGORY_ASK_USER`）。

边界：
- 无人值守与 IM 渠道（`channel-` 前缀）不弹卡：回文字提示，IM 保留 `!p` 命令；
- 手机放宽档下 unrestricted 插件由宿主判 `mobile_relaxed`，直接拒绝接入，不弹卡；
- 声明本电脑模式但未授予的弹「去设置授权」卡，点了只回 `plugin_grant_opened`，不接入；
- 本轮**不**补发绑定、不重试调用：用户点「接入」后由下一条消息生效。

问题面板镜像：`dispatch_and_wait` 弹卡时经 `card_mirror.open_card` 记 `card_kind=plugin_activation`
的只读镜像（`card_mirror_summary._input_kinds` 认 `input_kind`，摘要只取 `plugin_name`），结局见那里。
"""

from __future__ import annotations

import json
import logging
from typing import Any
from uuid import uuid4

from app.agent.services.unattended_policy import current_unattended
from app.config import config
from app.runtime.context import current_thread_id
from app.security_proxy import RustSecurityProxy
from app.tools import ack_unsupported, ask_user_tool
from app.tools.ask_user_tool import dispatch_and_wait
from app.tools.plugin_worker_constants import (
    ACTIVATION_STATUS_MOBILE_RELAXED,
    ACTIVATION_STATUS_NEEDS_LOCAL_GRANT,
    ACTIVATION_STATUS_READY,
    CHANNEL_THREAD_PREFIX,
    INPUT_KIND_PLUGIN_ACTIVATION,
    PLUGIN_ACTIVATED,
    PLUGIN_DECLINED,
    PLUGIN_GRANT_OPENED,
)

logger = logging.getLogger(__name__)

# 接入卡只认确认标记作答（同 share_tool / secret_env_remote 在自己模块里登记）。
ask_user_tool._ACK_ONLY_MARKERS.setdefault(
    INPUT_KIND_PLUGIN_ACTIVATION, frozenset({PLUGIN_ACTIVATED, PLUGIN_DECLINED, PLUGIN_GRANT_OPENED})
)

#: 卡片里的问题 id（单题卡，前端按它回 answers）。
ACTIVATION_QUESTION_ID = "plugin_activation"


def _manual_message(plugin_id: str) -> str:
    return (
        f"Error: 插件 {plugin_id} 还没接入本对话。当前环境不能弹接入卡片："
        "请在顶栏『插件』菜单把插件接入本对话（IM 对话用 !p 命令）后再调用；本轮不要重试。"
    )


def _not_activatable_message(plugin_id: str) -> str:
    return (
        f"Error: 插件 {plugin_id} 无法接入本对话：未安装、未启用，或没有可用的 Worker 与 Skill"
        "（Skill 被关闭也算）。请改用其它方式完成任务，或告诉用户去检查插件状态。"
    )


def _mobile_relaxed_message(name: str) -> str:
    return (
        f"Error: 当前对话处于手机放宽档，插件「{name}」属于本电脑模式插件，已拒绝接入。"
        "需要回电脑端取消手机放宽后再接入；本轮请改用其它方式继续。"
    )


def _activated_message(name: str) -> str:
    return (
        f"用户已把插件「{name}」接入本对话，从下一条消息开始生效，本轮它仍不可用。"
        "不要重试这次调用：请告诉用户已接入、请用户再说一次需求，或先用其它方式继续。"
    )


def _declined_message(name: str) -> str:
    return f"用户暂不接入插件「{name}」。不要再弹接入卡，改用其它方式完成任务或向用户说明限制。"


def _grant_opened_message(name: str) -> str:
    return (
        f"用户去设置为插件「{name}」授予本电脑模式。授权完成后用户可再次接入"
        "（接入同样从下一条消息开始生效）；本轮请改用其它方式继续。"
    )


def _timeout_message(name: str) -> str:
    return f"接入卡片超时未应答，插件「{name}」仍未接入。请改用其它方式继续，不要反复弹卡。"


def _selected_markers(answer: str) -> set[str]:
    try:
        payload = json.loads(answer)
    except (TypeError, ValueError):
        return set()
    answers = payload.get("answers") if isinstance(payload, dict) else None
    if not isinstance(answers, list):
        return set()
    markers: set[str] = set()
    for item in answers:
        if isinstance(item, dict):
            markers.update(str(value) for value in item.get("selected") or [])
    return markers


def _card_question(plugin_id: str, name: str, grant_required: bool, thread_id: str) -> dict[str, Any]:
    prompt = (
        f"插件「{name}」需要先在设置里授予本电脑模式，授权后再接入。"
        if grant_required
        else f"把插件「{name}」接入本对话？接入后从下一条消息开始生效，本轮不会重试调用。"
    )
    return {
        "id": ACTIVATION_QUESTION_ID,
        "question": prompt,
        "options": [],
        "allow_multiple": False,
        "input_kind": INPUT_KIND_PLUGIN_ACTIVATION,
        "plugin_id": plugin_id,
        "plugin_name": name,
        "grant_required": grant_required,
        # 卡片「接入」按它调宿主命令并写前端接入表（多窗口分栏时不能取活动对话）。
        "thread_id": thread_id,
    }


async def request_plugin_activation(plugin_id: str) -> str:
    """目标插件未接入时的卡片流程；返回给模型的回执（不是 Worker 调用结果）。"""
    thread_id = current_thread_id.get() or ""
    if current_unattended.get() or not thread_id or thread_id.startswith(CHANNEL_THREAD_PREFIX):
        return _manual_message(plugin_id)
    try:
        verdict = await RustSecurityProxy(config.rust_security_url).plugin_activation_check(
            {"plugin_id": plugin_id, "thread_id": thread_id}
        )
    except Exception as exc:
        logger.warning("plugin activation check failed plugin=%s: %s", plugin_id, type(exc).__name__)
        return _manual_message(plugin_id)
    plugin = verdict.get("plugin") or {}
    name = str(plugin.get("display_name") or plugin.get("name") or plugin_id)
    status = str(verdict.get("status") or "")
    if status == ACTIVATION_STATUS_MOBILE_RELAXED:
        return _mobile_relaxed_message(name)
    if status not in (ACTIVATION_STATUS_READY, ACTIVATION_STATUS_NEEDS_LOCAL_GRANT):
        return _not_activatable_message(plugin_id)
    question = _card_question(plugin_id, name, status == ACTIVATION_STATUS_NEEDS_LOCAL_GRANT, thread_id)
    answer = await dispatch_and_wait(uuid4().hex, [question])
    if answer is None:
        return _timeout_message(name)
    # 前端画不了接入卡：不接入、不记拒绝，请用户到图形版接入。
    if unsupported := ack_unsupported.reply_if_marked(answer, card=INPUT_KIND_PLUGIN_ACTIVATION, plugin_id=plugin_id):
        return unsupported
    markers = _selected_markers(answer)
    if PLUGIN_ACTIVATED in markers:
        return _activated_message(name)
    if PLUGIN_GRANT_OPENED in markers:
        return _grant_opened_message(name)
    return _declined_message(name)
