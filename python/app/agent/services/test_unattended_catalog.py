"""白名单可选项清单：粒度、分组与"基线已含"标注。"""

from __future__ import annotations

from app.agent.services.unattended_catalog import (
    SUMMARY_MAX,
    unattended_allowlist_options,
)
from app.agent.services.unattended_policy import (
    UNATTENDED_PROFILE_READ_ONLY,
    UNATTENDED_PROFILE_WORKSPACE_WRITE,
    is_tool_allowed_unattended,
)

SURFACE = {
    "text_file": "统一文本文件工具。action='read' 读取，'create' 创建。",
    "terminal": "统一终端工具。",
    "web_search": "公网检索。",
    "ask_user": "向用户追问。",
    "graph_add_node": "任务画布加节点。",
}


def _by_name(options):
    return {option.name: option for option in options}


def test_lists_both_the_whole_domain_and_its_single_action_names():
    """ "只让它跑命令、不让它杀进程"只能靠细粒度名表达，清单必须两级都给。"""
    options = _by_name(unattended_allowlist_options(SURFACE))

    assert options["terminal"].effect == "terminal"
    assert options["shell_execute"].effect == "terminal(action='execute')"
    assert options["shell_kill"].tool == "terminal"


def test_drops_names_that_would_mislead_whoever_reads_the_list():
    """ask_user 恒放行，画布工具在这个面上不存在——列出来只会让人误判。"""
    options = _by_name(unattended_allowlist_options(SURFACE))

    assert "ask_user" not in options
    assert "graph_add_node" not in options


def test_only_names_outside_the_surface_are_dropped_not_their_domain():
    """域名不在工具表里时，它的细粒度名也不该冒出来。"""
    options = _by_name(unattended_allowlist_options({"web_search": "公网检索。"}))

    assert set(options) == {"web_search"}


def test_baseline_labels_agree_with_the_runtime_decision():
    """标了"基线已含"的名字，必须真的不勾也能用；标 None 的必须真的用不上。"""
    options = unattended_allowlist_options(SURFACE)

    for option in options:
        allowed_readonly = is_tool_allowed_unattended(
            option.name,
            UNATTENDED_PROFILE_READ_ONLY,
            [],
            None,
        )
        if option.baseline == UNATTENDED_PROFILE_READ_ONLY:
            assert allowed_readonly, f"{option.name} 标了只读基线却过不了只读裁决"
        elif option.baseline == UNATTENDED_PROFILE_WORKSPACE_WRITE:
            assert not allowed_readonly, f"{option.name} 标了写基线却在只读档就放行"


def test_whole_domain_grants_are_never_called_baseline_covered():
    """text_file 在只读档能读，但勾它给的是读写全给——说"基线已含"是误导。"""
    options = _by_name(unattended_allowlist_options(SURFACE))

    assert options["text_file"].baseline is None
    assert options["read"].baseline == UNATTENDED_PROFILE_READ_ONLY
    assert options["file_create"].baseline == UNATTENDED_PROFILE_WORKSPACE_WRITE


def test_summary_is_cut_down_to_something_a_list_row_can_hold():
    long_description = "很长的说明。" * 200
    options = _by_name(unattended_allowlist_options({"terminal": long_description}))

    assert len(options["terminal"].summary) <= SUMMARY_MAX
    assert options["terminal"].summary.endswith("…")


def test_order_keeps_a_domain_and_its_actions_together():
    options = unattended_allowlist_options(SURFACE)
    names = [option.name for option in options]

    assert names.index("terminal") < names.index("shell_execute")
    assert [option.tool for option in options] == sorted(option.tool for option in options)
