"""`file_approval` 安全确认判定的单元测试。"""

from __future__ import annotations

from app.agent.services.file_approval import (
    AGENT_SAFETY_KIND,
    AGENT_SAFETY_TIMEOUT_SECONDS,
    FILE_EDIT_KIND,
    allows_turn_wide,
    build_agent_safety_event_extra,
    command_runs_code,
    command_writes_files,
    requires_agent_safety_confirmation,
    validate_action_name_for_confirmation,
)


def test_command_write_detection_positive():
    # 内联脚本写盘模式（经 python -c / node -e 等）都应命中。
    assert command_writes_files("python -c \"f = open('a.txt', 'w'); f.write('x')\"") is True
    assert command_writes_files("open(path, mode='wb').write(data)") is True
    assert command_writes_files("open(p, 'r+')") is True
    assert command_writes_files("wb.save(r'D:\\out\\report.xlsx')") is True
    assert command_writes_files("Path('a.md').write_text(content)") is True
    assert command_writes_files("Path('a.bin').write_bytes(b'..')") is True
    assert command_writes_files("df.to_csv('out.csv')") is True
    assert command_writes_files("df.to_excel(target)") is True
    assert command_writes_files("plt.savefig('chart.png')") is True
    assert command_writes_files("shutil.copy(src, dst)") is True
    assert command_writes_files("os.remove(tmp)") is True
    # shell 自身的写盘命令也应命中。
    assert command_writes_files("echo hello > out.txt") is True
    assert command_writes_files("cat a >> b.log") is True
    assert command_writes_files("Set-Content -Path a.txt -Value x") is True
    assert command_writes_files("rm -rf build") is True
    assert command_writes_files("Remove-Item a.txt") is True


def test_command_write_detection_negative():
    # 只读 / 纯查询命令不应命中。
    assert command_writes_files("") is False
    assert command_writes_files("python --version") is False
    assert command_writes_files("git status") is False
    assert command_writes_files('python -c "print(sum(range(10)))"') is False
    assert command_writes_files("python -c \"data = open('a.txt').read()\"") is False


def test_code_execution_detection_positive():
    for command in [
        "python script.py",
        "py -m pytest",
        "uv run python tools/a.py",
        "node build.js",
        "npm install",
        "npx vite build",
        "git status",
        "pytest app",
        "ruff check app",
        "cargo test",
    ]:
        assert command_runs_code(command) is True, command


def test_code_execution_detection_negative():
    assert command_runs_code("") is False
    assert command_runs_code("dir") is False
    assert command_runs_code("Get-ChildItem") is False


def test_agent_safety_confirmation_gates_requested_surfaces():
    assert requires_agent_safety_confirmation("text_file", {"action": "create"}, True) is True
    assert requires_agent_safety_confirmation("text_file", {"action": "read"}, True) is False
    assert (
        requires_agent_safety_confirmation(
            "office",
            {"action": "restore_version"},
            True,
        )
        is True
    )
    assert requires_agent_safety_confirmation("office", {"action": "read_content"}, True) is False
    assert (
        requires_agent_safety_confirmation(
            "terminal",
            {"action": "execute", "command": "git status"},
            True,
        )
        is True
    )
    assert requires_agent_safety_confirmation("terminal", {"action": "read"}, True) is False
    assert requires_agent_safety_confirmation("file_create", {}, True) is True
    assert requires_agent_safety_confirmation("file_modify", {}, True) is True
    assert requires_agent_safety_confirmation("skill", {"action": "load"}, True) is True
    assert requires_agent_safety_confirmation("skill_install", {"action": "commit"}, True) is True
    assert (
        requires_agent_safety_confirmation(
            "skill_install",
            {"action": "commit", "source_trust": "official_marketplace"},
            True,
        )
        is True
    )
    assert requires_agent_safety_confirmation("skill_install", {"action": "preview"}, True) is False
    assert requires_agent_safety_confirmation("plugin_pack", {}, True) is True
    assert requires_agent_safety_confirmation("creative_image", {}, True) is True
    assert (
        requires_agent_safety_confirmation(
            "office_pptx",
            {"action": "apply_changes"},
            True,
        )
        is True
    )
    assert requires_agent_safety_confirmation("office_pptx", {"action": "inspect"}, True) is False
    assert requires_agent_safety_confirmation("shell_execute", {"command": "git status"}, True) is True
    assert requires_agent_safety_confirmation("shell_execute", {"command": "echo x > a.txt"}, True) is True
    assert requires_agent_safety_confirmation("read", {"path": "a.txt"}, True) is False


def test_agent_safety_confirmation_disabled_never_gates():
    assert requires_agent_safety_confirmation("file_modify", {}, False) is False
    assert requires_agent_safety_confirmation("skill", {"action": "load"}, False) is False
    assert requires_agent_safety_confirmation("skill_install", {"action": "commit"}, False) is False
    assert requires_agent_safety_confirmation("plugin_pack", {}, False) is False
    assert requires_agent_safety_confirmation("creative_image", {}, False) is False
    assert requires_agent_safety_confirmation("shell_execute", {"command": "python a.py"}, False) is False


def test_creative_image_requires_per_call_approval() -> None:
    assert allows_turn_wide("creative_image") is False


def test_browser_login_sharing_toggle_always_requires_confirmation():
    toggle = {"action": "set_login_sharing", "enabled": False, "reason": "use agent account"}
    assert requires_agent_safety_confirmation("browser", toggle, True) is True
    # 隐私边界：即便关闭了通用安全确认也要逐次点头。
    assert requires_agent_safety_confirmation("browser", toggle, False) is True
    # 其它浏览器动作不弹卡。
    assert requires_agent_safety_confirmation("browser", {"action": "open", "url": "https://a"}, True) is False
    assert requires_agent_safety_confirmation("browser", {"action": "login", "domain": "a.com"}, True) is False
    # schema 里没有 action_name，标题由 tool_confirm 生成。
    assert validate_action_name_for_confirmation("browser", toggle) == ""


def test_agent_safety_event_extra_marks_timeout_and_kind():
    assert build_agent_safety_event_extra(
        "text_file",
        {"action": "modify", "path": "a.txt"},
    ) == {
        "kind": FILE_EDIT_KIND,
        "timeout_seconds": AGENT_SAFETY_TIMEOUT_SECONDS,
    }
    assert build_agent_safety_event_extra("file_modify") == {
        "kind": FILE_EDIT_KIND,
        "timeout_seconds": AGENT_SAFETY_TIMEOUT_SECONDS,
    }
    assert build_agent_safety_event_extra("file_modify", {"path": "deck.pptx"}) == {
        "kind": AGENT_SAFETY_KIND,
        "timeout_seconds": AGENT_SAFETY_TIMEOUT_SECONDS,
    }
    assert build_agent_safety_event_extra("file_modify", {"path": "report.docx"}) == {
        "kind": AGENT_SAFETY_KIND,
        "timeout_seconds": AGENT_SAFETY_TIMEOUT_SECONDS,
    }
    assert build_agent_safety_event_extra("file_modify", {"path": "book.xlsx"}) == {
        "kind": AGENT_SAFETY_KIND,
        "timeout_seconds": AGENT_SAFETY_TIMEOUT_SECONDS,
    }
    assert build_agent_safety_event_extra("shell_execute") == {
        "kind": AGENT_SAFETY_KIND,
        "timeout_seconds": AGENT_SAFETY_TIMEOUT_SECONDS,
    }


def test_action_name_validation_for_non_file_tools():
    assert validate_action_name_for_confirmation("file_modify", {}) == ""
    assert (
        validate_action_name_for_confirmation(
            "plugin_worker",
            {"worker_id": "ocr", "method": "scan"},
        )
        == ""
    )
    assert "action_name" in validate_action_name_for_confirmation("shell_execute", {})
    assert validate_action_name_for_confirmation("shell_execute", {"action_name": "运行测试"}) == ""
    assert "中文最多" in validate_action_name_for_confirmation(
        "shell_execute",
        {"action_name": "这是一个超过十五个中文字符的用途名称"},
    )
    assert "英文最多" in validate_action_name_for_confirmation(
        "shell_execute",
        {"action_name": "one two three four five six seven eight nine ten eleven"},
    )
