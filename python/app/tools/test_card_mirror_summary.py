"""确认卡只读镜像的摘要白名单：普通工具、MCP、插件、文件编辑只读约定字段，安装卡（mcp / cli）只列类别与条目名。

另有特殊提问卡带 frontend_unsupported 标记时的结局（作废，原因 `frontend_unsupported`）。
"""

from __future__ import annotations

import json
from typing import Any

import pytest

from app.agent.share_context.constants import INPUT_KIND_SHARE_CONFIRM
from app.install_approval import constants as install
from app.install_approval.ask import event_extra_for
from app.install_approval.payload import build_item, build_payload
from app.mcp.constants import APPROVAL_KIND_MCP_TOOL
from app.tools import card_mirror_summary
from app.tools.ack_unsupported import FRONTEND_UNSUPPORTED
from app.tools.ask_user_tool import INPUT_KIND_SECRET_ENV
from app.tools.card_mirror_constants import (
    ACTION_NAME_SUMMARY_MAX_CHARS,
    INSTALL_FIELD_ITEMS,
    INSTALL_FIELD_NAME,
    INSTALL_FIELD_SUBJECT,
    INSTALL_SUMMARY_MAX_ITEMS,
    LOGIN_STATE_QUESTION_ID,
    VOID_REASON_FRONTEND_UNSUPPORTED,
)
from app.tools.plugin_worker_constants import INPUT_KIND_PLUGIN_ACTIVATION
from app.tools.test_card_mirror import TOOL_INPUT


@pytest.mark.parametrize(
    ("tool_name", "tool_input", "extra", "expected"),
    [
        ("shell_execute", TOOL_INPUT, None, "跑一下构建脚本"),
        ("shell_execute", {"action_name": "长" * 200}, None, "长" * ACTION_NAME_SUMMARY_MAX_CHARS),
        (
            "mcp__srv__write",
            {"body": "SECRET"},
            {"kind": APPROVAL_KIND_MCP_TOOL, "mcp": {"server": "srv", "tool": "write", "scope": "x"}},
            "srv.write",
        ),
        ("plugin_worker", {"worker_id": "pdf", "method": "render", "params": {"k": "SECRET"}}, None, "pdf.render"),
        ("text_file", {"path": "D:\\work\\notes\\plan.md", "content": "SECRET"}, {"kind": "file_edit"}, "plan.md"),
        # 12-01：结构化字段优先，Agent 的动作名只兜底（它常复述卡头标题）。
        (
            "text_file",
            {"path": "D:\\work\\plan.md", "action_name": "修改文件：plan.md", "content": "SECRET"},
            {"kind": "file_edit"},
            "plan.md",
        ),
        (
            "schedule_create",
            {"title": "周报提醒", "action_name": "登记定时任务：周报提醒", "prompt": "SECRET"},
            None,
            "周报提醒",
        ),
        ("memory", {"action_name": "修改记忆：项目约定", "text": "SECRET"}, {"kind": "memory"}, "修改记忆：项目约定"),
        ("memory", {"text": "SECRET"}, {"kind": "memory"}, ""),
        ("knowledge", {"content": "SECRET"}, None, ""),
        ("subagent_tool", {"task": "SECRET"}, None, ""),
    ],
)
def test_confirm_summary_reads_only_whitelisted_fields(tool_name, tool_input, extra, expected) -> None:
    summary = card_mirror_summary.confirm_summary(tool_name, tool_input, extra)
    assert summary == expected and "SECRET" not in summary


ENV_SECRET = "SECRET-ENV-VALUE"


def _install_item(name: str, source: str) -> dict[str, Any]:
    """一条安装条目；命令、参数、变量名都带上密值，另夸一个带值的 env（载荷里本不该有）验证摘要不读。"""
    item = build_item(
        name=name,
        command=f"npx {ENV_SECRET}",
        args=["--token", ENV_SECRET],
        env_names=["API_TOKEN"],
        source=source,
        risk=[install.RISK_RUNS_INSTALL_SCRIPTS],
    )
    return {**item, "env": {"API_TOKEN": ENV_SECRET}}


def _install_summary(subject: str, names: list[str], source: str) -> str:
    payload = build_payload(subject, "preview-token", [_install_item(name, source) for name in names])
    tool_name = f"{subject}_install"
    return card_mirror_summary.confirm_summary(tool_name, payload, event_extra_for({}))


def test_install_whitelist_fields_match_the_payload_keys() -> None:
    assert (INSTALL_FIELD_SUBJECT, INSTALL_FIELD_ITEMS, INSTALL_FIELD_NAME) == (
        install.KEY_SUBJECT,
        install.KEY_ITEMS,
        install.KEY_NAME,
    )


@pytest.mark.parametrize(
    ("subject", "names", "source", "expected"),
    [
        (install.SUBJECT_MCP, ["github", "filesystem"], install.SOURCE_CONFIG, "mcp · github、filesystem"),
        (install.SUBJECT_CLI, ["ripgrep"], install.SOURCE_WINGET, "cli · ripgrep"),
    ],
)
def test_install_summary_lists_subject_and_item_names(subject, names, source, expected) -> None:
    summary = _install_summary(subject, names, source)
    assert summary == expected
    assert ENV_SECRET not in summary and "API_TOKEN" not in summary and "npx" not in summary


def test_install_summary_caps_item_names_and_reports_the_total() -> None:
    names = [f"server-{index}" for index in range(INSTALL_SUMMARY_MAX_ITEMS + 2)]
    summary = _install_summary(install.SUBJECT_MCP, names, install.SOURCE_CONFIG)
    listed = "、".join(names[:INSTALL_SUMMARY_MAX_ITEMS])
    assert summary == f"mcp · {listed} 等 {len(names)} 项"
    assert names[INSTALL_SUMMARY_MAX_ITEMS] not in summary and ENV_SECRET not in summary


@pytest.mark.parametrize(
    "question",
    [
        {"id": "plugin", "input_kind": INPUT_KIND_PLUGIN_ACTIVATION, "plugin_name": "PDF 工具"},
        {"id": INPUT_KIND_SECRET_ENV, "input_kind": INPUT_KIND_SECRET_ENV, "names": ["API_TOKEN"]},
        {"id": "share", "input_kind": INPUT_KIND_SHARE_CONFIRM},
        {"id": LOGIN_STATE_QUESTION_ID, "site": "example.com"},
    ],
)
def test_frontend_unsupported_answer_settles_as_a_void_not_a_refusal(question) -> None:
    """终端回了 frontend_unsupported 标记：记作废（「终端不支持」），不记 rejected 也不记 answered。"""
    spec = card_mirror_summary.card_spec([question])
    assert spec is not None
    marked = json.dumps({"answers": [{"question_id": question["id"], "selected": [FRONTEND_UNSUPPORTED]}]})
    assert card_mirror_summary.card_settlement(spec, marked) == (None, VOID_REASON_FRONTEND_UNSUPPORTED)
    unmarked = json.dumps({"answers": [{"question_id": question["id"], "selected": []}]})
    assert card_mirror_summary.card_settlement(spec, unmarked)[1] is None
