from app.agent.nodes.tool_confirm import _timeout_category
from app.agent.services.file_approval import FILE_EDIT_KIND, session_approval_key


def _category(tool_name: str, args: dict | None = None, **flags: bool) -> str:
    return _timeout_category(
        tool_name,
        args or {},
        session_approval_key(tool_name),
        memory_write=flags.get("memory_write", False),
        skill_script=flags.get("skill_script", False),
        rule_proposal=flags.get("rule_proposal", False),
    )


def test_flags_take_priority():
    assert _category("rule_proposal", rule_proposal=True) == "rule_proposal"
    assert _category("memory", memory_write=True) == "memory"
    assert _category("skill", skill_script=True) == "skill_script"


def test_tool_families():
    assert _category("shell_execute", {"command": "ls"}) == "shell"
    assert _category("terminal", {"action": "execute", "command": "ls"}) == "shell"
    assert _category("skill_install") == "install"
    assert _category("some_unknown_tool") == "other"


def test_file_edit_family():
    assert (
        _timeout_category(
            "write_file",
            {},
            FILE_EDIT_KIND,
            memory_write=False,
            skill_script=False,
            rule_proposal=False,
        )
        == "file_edit"
    )
