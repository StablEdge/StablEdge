"""terminal / secret_env 的说明按运行平台输出：Windows 保持 PowerShell / CMD 原文，macOS / Linux 给 bash / zsh。

模块导入时按 ``sys.platform`` 定稿说明（进程内不变，不破坏 system prefix 缓存），所以这里直接测
替换函数与 Windows 原文常量，不依赖跑测试的机器是什么系统。
"""

from __future__ import annotations

import logging
import sys

import pytest

from app.agent.prompts import shell_runtime_rules
from app.tools import secret_env_tool, shell_tool


def test_posix_rules_are_written_separately_without_windows_syntax() -> None:
    # mac 分支不从 Windows 文案做替换（0.4.5 起上游改成英文短规则），独立维护 bash / zsh 版本。
    posix = shell_runtime_rules._LOCAL_RULES_POSIX
    assert "python - <<'PY'" in posix
    for windows_only in ("PowerShell", "'@ | python -", "$LASTEXITCODE", "findstr", "CMD"):
        assert windows_only not in posix


def test_shell_doc_replacement_anchors_exist_in_windows_text() -> None:
    # 上游改了 Windows 文案而这里没跟上时，替换会静默失效，mac 又拿到 PowerShell 写法。
    for windows, _posix in shell_tool._POSIX_DOC_REPLACEMENTS:
        assert windows in shell_tool._SHELL_EXECUTE_DOC_WINDOWS
    assert secret_env_tool._WINDOWS_REF_DOC in secret_env_tool._SECRET_ENV_DESCRIPTION_WINDOWS


def test_posix_shell_doc_uses_bash() -> None:
    doc = shell_tool._posix_doc(shell_tool._SHELL_EXECUTE_DOC_WINDOWS)
    usage = doc.split("Args:")[0]
    assert "python - <<'PY'" in usage
    assert "here-string" not in usage and "'@ | python -" not in usage
    assert '``"$NAME"``' in doc
    assert "$env:NAME" not in doc and "%NAME%" not in doc
    # 公共段落不受影响。
    assert "python -m pip install <包名>" in doc
    assert "script_path" in doc


def test_posix_secret_env_description_uses_bash() -> None:
    text = secret_env_tool._posix_description(secret_env_tool._SECRET_ENV_DESCRIPTION_WINDOWS)
    assert '``"$OPENAI_API_KEY"`` (bash / zsh)' in text
    # 本机引用不再出现 PowerShell / CMD 写法；SSH 远端那句仍按远端 shell 列出。
    assert secret_env_tool._WINDOWS_REF_DOC not in text and "%OPENAI_API_KEY%" not in text


def test_module_level_docs_match_current_platform() -> None:
    doc = shell_tool._shell_execute.__doc__
    desc = secret_env_tool.secret_env.description
    if sys.platform == "win32":
        assert doc == shell_tool._SHELL_EXECUTE_DOC_WINDOWS
        assert desc == secret_env_tool._SECRET_ENV_DESCRIPTION_WINDOWS
    else:
        assert doc == shell_tool._posix_doc(shell_tool._SHELL_EXECUTE_DOC_WINDOWS)
        assert desc == secret_env_tool._posix_description(secret_env_tool._SECRET_ENV_DESCRIPTION_WINDOWS)


def test_saved_message_on_windows_keeps_powershell_and_cmd(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(secret_env_tool.sys, "platform", "win32")
    text = secret_env_tool._saved_message(["OSS_ID", "OSS_SECRET"])
    assert text == (
        "用户已保存 OSS_ID, OSS_SECRET（值未经过你）。执行命令时传 "
        "terminal(action='execute', secret_env=['OSS_ID', 'OSS_SECRET'], ...)，"
        "命令里用 $env:OSS_ID、$env:OSS_SECRET（PowerShell）或 %NAME%（CMD）引用；"
        "SSH 远端用 $NAME（sh）或 $env:NAME（Windows PowerShell），每台主机第一次使用需用户确认；不要把值打印出来。"
    )


@pytest.mark.parametrize("platform", ["darwin", "linux"])
def test_saved_message_on_posix_uses_bash(monkeypatch: pytest.MonkeyPatch, platform: str) -> None:
    monkeypatch.setattr(secret_env_tool.sys, "platform", platform)
    text = secret_env_tool._saved_message(["OSS_ID", "OSS_SECRET"])
    assert '"$OSS_ID"、"$OSS_SECRET"（bash / zsh）' in text
    assert "secret_env=['OSS_ID', 'OSS_SECRET']" in text
    assert "$env:" not in text and "%NAME%" not in text
