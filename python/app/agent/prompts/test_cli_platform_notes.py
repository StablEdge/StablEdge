"""CLI 说明按平台定稿（mac 分支）：Windows 文案与 domode 逐字一致，macOS / Linux 用 POSIX 措辞。

宿主在 mac 上生成的是 ``#!/bin/sh`` + ``exec`` 的 shim（``src-tauri/src/cli/shim_macos.rs``），参数原样透传，
所以 POSIX 版不提 cmd 的特殊字符；Windows 版仍要提（``.cmd`` shim 里 cmd 会再解释 ``& | < > ^ %``）。
另守护：Windows PowerShell 才有的「cd 失败停在本行」不出现在 POSIX 的终端规则与工具说明里。
"""

from __future__ import annotations

import sys
import unittest

from app.agent.prompts import cli_head
from app.agent.prompts.shell_runtime_rules import _LOCAL_RULES_POSIX
from app.agent.services import cli_adapter
from app.tools.terminal_description import TERMINAL_TOOL_DESCRIPTION_POSIX

#: domode 0.4.6 原文（金样）：Windows 上必须逐字不变。
_WINDOWS_NOTE = (
    "These are the local command-line tools the user registered on this computer. "
    "Run them only through the terminal tool, using the invocation shown; "
    "every command goes through the user's shell authorization level and may need approval, "
    "exactly like any other terminal command. "
    "Where secret env names are listed, inject them with terminal's secret_env parameter "
    "(manage them with the secret_env tool); never ask for or print their values. "
    "npx entries download the pinned package on first use. "
    "If a name is not found, or an argument contains characters cmd treats specially (& | < > ^ %), "
    "run the listed path instead. "
    "When a task involves a service or platform, check this list first; "
    "tool_search keywords also find these CLIs. "
    "以用户本人账号登录的平台 CLI（办公 IM、审批、代码托管等）：本机对话里查询类命令直接执行，"
    "写操作（发消息、审批、改工单、非 GET 的 api 调用等）每次都会弹确认卡，不要加 --yes / -y 跳过 CLI 自己的确认；"
    "外部会话（IM 渠道、远程控制、外部任务）里这些 CLI 不可用，也不要尝试；不要读、打印或转发 CLI 的令牌和配置文件。"
)
#: 本人身份平台 CLI 的检索口径（domode 0.4.6，与平台无关；POSIX 版也必须带上）。
_IDENTITY_SEARCH_NOTE = (
    "以用户本人账号登录的平台 CLI：查询直接执行，写操作每次弹确认卡；"
    "外部会话里不可用，也不要尝试；不要读取或打印它的令牌和配置。"
)
_WINDOWS_SEARCH_USAGE = (
    "Local CLI, not a tool: run it with the terminal tool using the invocation "
    "(or the path, if the name is not found or an argument contains & | < > ^ %); "
    "it is approved per the user's shell authorization level. "
    f"{_IDENTITY_SEARCH_NOTE}"
)
_CMD_ONLY_PHRASES = ("cmd", "^", "%", ".cmd", "PATHEXT")
_BYPASS_PHRASES = ("without approval", "no approval", "skip approval", "pre-approved", "auto-approved")
_CD_GUARD_PHRASES = ("cd failed", "rest of this command line", "cd fails")


class CliPlatformNotesTests(unittest.TestCase):
    def test_windows_texts_are_verbatim(self) -> None:
        self.assertEqual(cli_head._usage_note_for("win32"), _WINDOWS_NOTE)
        self.assertEqual(cli_adapter._search_usage_for("win32"), _WINDOWS_SEARCH_USAGE)

    def test_selection_follows_the_running_platform(self) -> None:
        windows = sys.platform == "win32"
        self.assertEqual(cli_head.CLI_USAGE_NOTE == _WINDOWS_NOTE, windows)
        self.assertEqual(cli_adapter.CLI_SEARCH_USAGE == _WINDOWS_SEARCH_USAGE, windows)
        self.assertEqual(cli_head.CLI_USAGE_NOTE, cli_head._usage_note_for(sys.platform))
        self.assertEqual(cli_adapter.CLI_SEARCH_USAGE, cli_adapter._search_usage_for(sys.platform))

    def test_posix_texts_drop_cmd_rules_and_keep_the_path_fallback(self) -> None:
        for platform in ("darwin", "linux"):
            for text in (cli_head._usage_note_for(platform), cli_adapter._search_usage_for(platform)):
                for phrase in _CMD_ONLY_PHRASES:
                    self.assertNotIn(phrase, text, f"{platform}: {phrase}")
                self.assertIn("path", text)
                self.assertIn("quote", text)
                self.assertIn("bash / zsh", text)

    def test_posix_note_keeps_terminal_approval_and_secret_env(self) -> None:
        lowered = cli_head._usage_note_for("darwin").lower()
        self.assertIn("terminal", lowered)
        self.assertIn("approval", lowered)
        self.assertIn("secret_env", lowered)
        self.assertIn("tool_search", lowered)
        self.assertIn("service or platform", lowered)
        usage = cli_adapter._search_usage_for("darwin").lower()
        self.assertIn("terminal", usage)
        self.assertIn("authorization", usage)
        for phrase in _BYPASS_PHRASES:
            self.assertNotIn(phrase, lowered)
            self.assertNotIn(phrase, usage)

    def test_posix_texts_keep_the_identity_cli_note(self) -> None:
        self.assertIn(cli_head.IDENTITY_CLI_NOTE_ZH, cli_head._usage_note_for("darwin"))
        self.assertIn(_IDENTITY_SEARCH_NOTE, cli_adapter._search_usage_for("darwin"))

    def test_posix_shell_docs_do_not_promise_the_powershell_cd_guard(self) -> None:
        for text in (_LOCAL_RULES_POSIX.lower(), TERMINAL_TOOL_DESCRIPTION_POSIX.lower()):
            for phrase in _CD_GUARD_PHRASES:
                self.assertNotIn(phrase, text)


if __name__ == "__main__":
    unittest.main()
