from app.agent.services.tool_protocol import (
    canonical_tool_identity,
    is_office_write,
    is_parallel_safe_tool_call,
    is_readonly_tool_call,
    is_terminal_execute,
    is_text_file_write,
    normalize_legacy_tool_call,
    render_tool_allowlist_name,
    tool_matches_allowlist,
)


def test_legacy_tool_call_is_rewritten_to_domain_action() -> None:
    call = normalize_legacy_tool_call({"name": "browser_click", "args": {"selector": "#submit"}, "id": "call-1"})
    assert call == {
        "name": "browser",
        "args": {"action": "click", "selector": "#submit"},
        "id": "call-1",
    }


def test_legacy_office_actions_are_semantically_normalized() -> None:
    assert canonical_tool_identity("office_docx", {"action": "inspect"}) == (
        "office",
        "inspect_layout",
    )
    call = normalize_legacy_tool_call({"name": "office_version", "args": {"action": "restore", "version_id": "v1"}})
    assert call["name"] == "office"
    assert call["args"]["action"] == "restore_version"

    apply_call = normalize_legacy_tool_call(
        {
            "name": "office_pptx",
            "args": {
                "action": "apply_changes",
                "path": "deck.pptx",
                "action_name": "修改首页",
                "change_set_json": '{"operations":[]}',
                "title": "旧版无关字段",
            },
        }
    )
    assert apply_call["args"] == {
        "action": "apply_changes",
        "path": "deck.pptx",
        "kind": "pptx",
        "action_name": "修改首页",
        "change_set": {"operations": []},
    }


def test_action_level_safety_classification() -> None:
    assert is_readonly_tool_call("memory", {"action": "get"})
    assert not is_readonly_tool_call("memory", {"action": "forget"})
    assert is_parallel_safe_tool_call("text_file", {"action": "read"})
    assert not is_parallel_safe_tool_call("text_file", {"action": "modify"})
    assert is_text_file_write("file_create", {})
    assert is_terminal_execute("terminal", {"action": "execute"})
    assert is_office_write("office", {"action": "restore_version"})


def test_rendered_allowlist_name_never_widens_a_narrow_grant() -> None:
    """渲染是给模型/用户看"这个名字授予什么"，不能把窄授权说成整个域。"""
    assert render_tool_allowlist_name("read") == "text_file(action='read')"
    assert render_tool_allowlist_name("office_docx") == "office(kind='docx')"
    assert render_tool_allowlist_name("office_version") != "office"
    assert "list_versions" in render_tool_allowlist_name("office_version")
    assert render_tool_allowlist_name("terminal") == "terminal"


def test_legacy_allowlist_matches_only_the_corresponding_domain_action() -> None:
    assert tool_matches_allowlist(
        "office",
        {"action": "apply_changes", "kind": "pptx"},
        frozenset({"office_pptx"}),
    )
    assert not tool_matches_allowlist(
        "office",
        {"action": "apply_changes", "kind": "docx"},
        frozenset({"office_pptx"}),
    )
    assert tool_matches_allowlist(
        "text_file",
        {"action": "create"},
        frozenset({"file_create"}),
    )
    assert not tool_matches_allowlist(
        "text_file",
        {"action": "modify"},
        frozenset({"file_create"}),
    )
