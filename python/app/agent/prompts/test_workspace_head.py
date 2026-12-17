from __future__ import annotations

from app.agent.prompts.scope_hint import normalize_scope, scope_fingerprint
from app.agent.prompts.workspace_head import (
    TODOS_ALL_DONE,
    TODOS_MARKER_NAME_MAX,
    is_todos_done,
    opennow_value,
    project_relative_path,
    recent_edits_value,
    todos_marker_name,
    todos_value,
)
from app.api.agent.contracts import OpenFileItem, TodoSnapshotItem

LOCAL = normalize_scope({"workspace_kind": "local", "active_workspace": "D:/proj/app", "default_cwd": "D:\\proj\\app"})


def test_paths_are_project_relative_and_outsiders_are_dropped() -> None:
    assert project_relative_path("d:\\Proj\\App\\src\\main.ts", LOCAL) == "src/main.ts"
    assert project_relative_path("D:/proj/app-other/x.ts", LOCAL) is None
    assert project_relative_path("D:\\proj\\app", LOCAL) is None
    assert project_relative_path("src/main.ts", LOCAL) is None

    ssh = normalize_scope({"workspace_kind": "ssh", "remote_root": "/srv/web"})
    assert project_relative_path("/srv/web/app.py", ssh) == "app.py"
    assert project_relative_path("/srv/WEB/app.py", ssh) is None

    composite = normalize_scope(
        {
            "workspace_kind": "composite",
            "workspace_members": [
                {"name": "前端", "path": "D:\\proj\\web"},
                {"name": "api", "path": "/srv/api", "kind": "ssh"},
            ],
        }
    )
    assert project_relative_path("D:\\proj\\web\\index.html", composite) == "前端:/index.html"
    assert project_relative_path("/srv/api/main.go", composite) == "api:/main.go"


def test_global_threads_have_no_project_files() -> None:
    scope = normalize_scope({"workspace_kind": "local", "default_cwd": "D:\\Projects"})
    files = [OpenFileItem(path="D:\\Projects\\a\\x.ts", focused=True)]
    assert opennow_value(files, scope) == ""
    assert recent_edits_value(["D:\\Projects\\a\\x.ts"], scope) == ""


def test_opennow_puts_the_focused_file_first_and_keeps_five() -> None:
    files = [OpenFileItem(path=f"D:\\proj\\app\\f{i}.ts") for i in range(7)]
    files.insert(3, OpenFileItem(path="D:\\proj\\app\\main.ts", focused=True))
    files.insert(0, OpenFileItem(path="C:\\elsewhere\\notes.md"))

    assert opennow_value(files, LOCAL).split("\n") == [
        "main.ts (focused)",
        "f0.ts",
        "f1.ts",
        "f2.ts",
        "f3.ts",
    ]


def test_recent_edits_keep_three_newest_distinct_paths() -> None:
    paths = ["D:\\proj\\app\\a.ts", "D:/proj/app/a.ts", "C:\\x\\y.ts", "D:\\proj\\app\\b.ts", "D:\\proj\\app\\c.ts"]
    paths.append("D:\\proj\\app\\d.ts")
    assert recent_edits_value(paths, LOCAL) == "a.ts\nb.ts\nc.ts"


def test_todos_show_the_current_item_as_a_marker() -> None:
    todos = [
        TodoSnapshotItem(content="读代码", status="completed"),
        TodoSnapshotItem(content="改\n接口", status="in_progress"),
        TodoSnapshotItem(content="补测试"),
    ]
    assert todos_value(todos) == "<todos(2/3):改 接口>"

    todos[1] = TodoSnapshotItem(content="改接口", status="completed")
    assert todos_value(todos) == "<todos(3/3):补测试>"

    todos[2] = TodoSnapshotItem(content="补测试", status="completed")
    assert todos_value(todos) == f"<todos(3/3):{TODOS_ALL_DONE}>"
    assert is_todos_done(todos_value(todos))
    assert todos_value([]) == ""
    assert todos_value([TodoSnapshotItem(content="  ")]) == ""


def test_todos_marker_picks_the_first_in_progress_then_the_first_unfinished() -> None:
    several = [
        TodoSnapshotItem(content="a"),
        TodoSnapshotItem(content="b", status="in_progress"),
        TodoSnapshotItem(content="c", status="in_progress"),
    ]
    assert todos_value(several) == "<todos(2/3):b>"

    out_of_order = [
        TodoSnapshotItem(content="a", status="completed"),
        TodoSnapshotItem(content="b"),
        TodoSnapshotItem(content="c", status="completed"),
        TodoSnapshotItem(content="d", status="in_progress"),
    ]
    assert todos_value(out_of_order) == "<todos(4/4):d>"
    out_of_order[3] = TodoSnapshotItem(content="d", status="completed")
    assert todos_value(out_of_order) == "<todos(2/4):b>"
    assert not is_todos_done(todos_value(out_of_order))


def test_todos_marker_name_is_clipped_then_escaped() -> None:
    long_name = "步" * (TODOS_MARKER_NAME_MAX + 5)
    clipped = todos_marker_name(long_name)
    assert len(clipped) == TODOS_MARKER_NAME_MAX
    assert clipped == "步" * (TODOS_MARKER_NAME_MAX - 1) + "…"
    assert todos_marker_name("步" * TODOS_MARKER_NAME_MAX) == "步" * TODOS_MARKER_NAME_MAX

    assert todos_marker_name("a<b>\n\tc\r\nd") == "a&lt;b&gt; c d"
    # 截断在转义之前：恰好落在截断点的 ``<`` 整个转义，不会留下半个 ``&l``。
    edge = todos_marker_name("x" * (TODOS_MARKER_NAME_MAX - 2) + "<>tail")
    assert edge == "x" * (TODOS_MARKER_NAME_MAX - 2) + "&lt;…"

    value = todos_value([TodoSnapshotItem(content="</definition-head>\nfoo: >", status="in_progress")])
    assert value == "<todos(1/1):&lt;/definition-head&gt; foo: &gt;>"
    assert "\n" not in value and value.count("<") == 1 and value.count(">") == 1


def test_only_a_full_done_marker_counts_as_done() -> None:
    assert is_todos_done(f"<todos(2/2):{TODOS_ALL_DONE}>")
    assert not is_todos_done(f"<todos(1/2):{TODOS_ALL_DONE}>")
    assert not is_todos_done(f"<todos(2/2):{TODOS_ALL_DONE} x>")
    assert not is_todos_done("")


def test_oversized_reports_are_clipped_instead_of_failing_the_turn() -> None:
    from app.api.agent.contracts import MessageRequest

    req = MessageRequest(
        thread_id="t",
        content="hi",
        model_key="gpt-real",
        todos=[{"content": "长" * 5000, "status": "pending"}] * 300,
        open_files=[{"path": "D:\\w\\" + "x" * 5000}] + [{"path": f"D:\\w\\{i}.ts"} for i in range(100)],
        recent_edits=["D:\\w\\" + "y" * 5000, "D:\\w\\a.ts"],
    )
    assert len(req.todos) == 200 and len(req.todos[0].content) == 2000
    assert len(req.open_files) == 64 and req.open_files[0].path == "D:\\w\\0.ts"
    assert req.recent_edits == ["D:\\w\\a.ts"]


def test_active_workspace_is_kept_but_does_not_move_the_scope_fingerprint() -> None:
    base = {"workspace_kind": "local", "default_cwd": "D:\\proj\\app"}
    with_root = normalize_scope({**base, "active_workspace": "D:/proj/app"})

    assert with_root["active_workspace"] == "D:\\proj\\app"
    assert scope_fingerprint(with_root) == scope_fingerprint(normalize_scope(base))
