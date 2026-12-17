"""远端会话场景说明：必须点名登记工具，且不能引用任何随请求变化的东西。

这一段是"模型给出本机路径当交付"这个失败的唯一防线（工具描述之外）。它现在作为一条上下文消息
插在 messages 最前，所以除了内容本身，**确定性**也要锁住：这条消息处在 prompt cache 命中前缀
的最前段，任何随请求变化的值都会让每一轮都重建缓存。
"""

from __future__ import annotations

from app.agent.prompts.remote_surface import REMOTE_SURFACE_CONTEXT
from app.agent.services.mode_policy import SURFACE_LOCAL, SURFACE_REMOTE
from app.tools.artifact_constants import ARTIFACT_REPORT_TOOL_NAME


def test_it_names_the_only_way_a_file_reaches_the_other_side() -> None:
    # 宿主只发 artifact_report 登记过的产物，模型这边没有别的发文件手段。不引导就永远空转。
    assert ARTIFACT_REPORT_TOOL_NAME in REMOTE_SURFACE_CONTEXT
    assert "They cannot see this machine's disk" in REMOTE_SURFACE_CONTEXT


def test_it_explains_that_nobody_can_approve() -> None:
    # 无人值守被拒时反复重试同一个动作是实测里最贵的一种空转。
    assert "No one can click confirm for you" in REMOTE_SURFACE_CONTEXT


def test_it_does_not_offer_capabilities_the_model_no_longer_has() -> None:
    # 换模型 / 新建对话 / 开插件已经改成用户自己在聊天框里敲 `!` 命令。留着旧工具名的话，
    # 模型会去调一个不存在的工具，白烧一轮。
    for gone in ("remote_send_file", "remote_plugin", "remote_conversation", "remote_model"):
        assert gone not in REMOTE_SURFACE_CONTEXT


def test_nothing_is_left_to_be_filled_in_per_request() -> None:
    # 逐字一致是硬要求：这条消息在缓存命中前缀的最前段，掺进一个时间戳或对话 id 就等于每轮
    # 冷启动。留下未替换的 `{}` 占位符是把它变成模板的第一步，在这里就拦掉。
    assert "{" not in REMOTE_SURFACE_CONTEXT
    assert "}" not in REMOTE_SURFACE_CONTEXT


def test_surfaces_are_a_two_value_switch() -> None:
    # 说明的注入条件就是这个开关；缺省必须是 local，否则桌面对话会拿到远端说明。
    assert SURFACE_REMOTE != SURFACE_LOCAL
