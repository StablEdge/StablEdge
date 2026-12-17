from __future__ import annotations

import asyncio
from pathlib import Path

from app.skills.constants import (
    SKILL_ACTION_COPY_FILE,
    SKILL_ACTION_LIST,
    SKILL_ACTION_LIST_FILES,
    SKILL_ACTION_LOAD,
    SKILL_ACTION_READ_FILE,
    SKILL_ACTION_READ_SECTION,
    SKILL_ACTION_SEARCH,
    SKILL_FILE_MISSING_NAME_ERROR,
    SKILL_FILE_MISSING_PATH_ERROR,
    SKILL_LIST_DESC_MAX_CHARS,
    SKILL_LIST_PAGE_SIZE,
)
from app.skills.registry import SkillMetadata, SkillRegistry
from app.tools.skill_tool import SkillToolInput, create_skill_tool


def _registry() -> SkillRegistry:
    registry = SkillRegistry()
    registry.register(
        SkillMetadata(
            name="pptx",
            description="PowerPoint PPTX 幻灯片 演示文稿",
            instructions="Use office_pptx for PPTX files.",
            allowed_tools=["office_pptx"],
        )
    )
    registry.register(SkillMetadata(name="pdf", description="PDF 文档", instructions="Use pdf_read."))
    return registry


def _fork_registry() -> SkillRegistry:
    registry = SkillRegistry()
    registry.register(
        SkillMetadata(
            name="fork-demo",
            description="fork",
            instructions="PRIVATE_FORK_BODY",
            context="fork",
            allowed_tools=[],
        )
    )
    return registry


def test_fork_async_load_without_runner_fails_closed() -> None:
    result = asyncio.run(
        create_skill_tool(_fork_registry()).ainvoke(
            {
                "action_name": "运行隔离技能",
                "action": SKILL_ACTION_LOAD,
                "skill_name": "fork-demo",
            }
        )
    )

    assert "isolated fork execution is unavailable" in result
    assert "PRIVATE_FORK_BODY" not in result


def test_fork_runner_exception_never_falls_back_inline() -> None:
    tool = create_skill_tool(_fork_registry())

    async def _fail(_skill_name: str, _body: str) -> str:
        raise RuntimeError("private failure")

    tool.set_fork_runner(_fail)
    result = asyncio.run(
        tool.ainvoke(
            {
                "action_name": "运行隔离技能",
                "action": SKILL_ACTION_LOAD,
                "skill_name": "fork-demo",
            }
        )
    )

    assert "isolated fork execution failed" in result
    assert "PRIVATE_FORK_BODY" not in result
    assert "private failure" not in result


def test_args_schema_supports_search_and_load_actions() -> None:
    schema = SkillToolInput.model_json_schema()

    assert "action" in schema["properties"]
    assert "action_name" in schema["properties"]
    assert "query" in schema["properties"]
    assert "top_k" in schema["properties"]
    assert schema["properties"]["action"]["default"] == SKILL_ACTION_LOAD


def test_run_script_arrays_accept_provider_json_strings() -> None:
    parsed = SkillToolInput.model_validate(
        {
            "action_name": "运行脚本",
            "action": "run_script",
            "skill_name": "pdf",
            "path": "scripts/extract_text.py",
            "argv": '["sample.pdf"]',
            "network_hosts": "[]",
        }
    )

    assert parsed.argv == ["sample.pdf"]
    assert parsed.network_hosts == []


def test_search_returns_matching_skill_without_body() -> None:
    tool = create_skill_tool(_registry())

    result = tool.invoke({"action_name": "检索PPT技能", "action": SKILL_ACTION_SEARCH, "query": "创建 PPTX 幻灯片"})

    assert "pptx" in result
    assert "PowerPoint" in result
    assert "Use office_pptx for PPTX files." not in result
    assert "skill(action_name=..., " in result


def test_load_returns_skill_body_and_allowed_tools() -> None:
    tool = create_skill_tool(_registry())

    result = tool.invoke({"action_name": "加载PPT技能", "action": SKILL_ACTION_LOAD, "skill_name": "pptx"})

    assert "## Skill: pptx" in result
    assert "Allowed tools for this skill: office_pptx\nOther tools need user confirmation" in result
    assert "Use office_pptx for PPTX files." in result


def test_default_load_action_with_action_name_still_loads() -> None:
    tool = create_skill_tool(_registry())

    result = tool.invoke({"action_name": "加载PDF技能", "skill_name": "pdf"})

    assert "## Skill: pdf" in result
    assert "Use pdf_read." in result


def test_search_requires_query() -> None:
    tool = create_skill_tool(_registry())

    result = tool.invoke({"action_name": "检索技能", "action": SKILL_ACTION_SEARCH})

    assert "query is required" in result


def test_list_returns_all_skills_with_total_count() -> None:
    tool = create_skill_tool(_registry())

    result = tool.invoke({"action_name": "浏览技能目录", "action": SKILL_ACTION_LIST})

    assert "2 total" in result
    assert "- pdf:" in result
    assert "- pptx:" in result
    # 目录只给索引，不泄漏正文。
    assert "Use office_pptx for PPTX files." not in result


def _big_registry(count: int) -> SkillRegistry:
    registry = SkillRegistry()
    for i in range(count):
        registry.register(
            SkillMetadata(
                name=f"skill-{i:04d}",
                description="x" * (SKILL_LIST_DESC_MAX_CHARS + 50),
                instructions="body",
            )
        )
    return registry


def test_list_paginates_and_truncates_descriptions() -> None:
    total = SKILL_LIST_PAGE_SIZE + 3
    tool = create_skill_tool(_big_registry(total))

    page1 = tool.invoke({"action_name": "浏览技能目录", "action": SKILL_ACTION_LIST, "page": 1})
    page2 = tool.invoke({"action_name": "浏览技能目录", "action": SKILL_ACTION_LIST, "page": 2})

    assert f"{total} total (page 1/2" in page1
    assert page1.count("- skill-") == SKILL_LIST_PAGE_SIZE
    assert "page=2" in page1  # 翻页指引
    assert f"{total} total (page 2/2" in page2
    assert page2.count("- skill-") == 3
    assert "page=3" not in page2

    # 简介必须截断：任何一行都不允许携带完整超长 description。
    full_desc = "x" * (SKILL_LIST_DESC_MAX_CHARS + 50)
    assert full_desc not in page1
    assert ("x" * SKILL_LIST_DESC_MAX_CHARS + "…") in page1


def test_list_clamps_out_of_range_page() -> None:
    tool = create_skill_tool(_registry())

    result = tool.invoke({"action_name": "浏览技能目录", "action": SKILL_ACTION_LIST, "page": 99})

    assert "page 1/1" in result


def test_wildcard_search_falls_back_to_list() -> None:
    tool = create_skill_tool(_registry())

    result = tool.invoke({"action_name": "检索技能", "action": SKILL_ACTION_SEARCH, "query": "*"})

    assert "2 total" in result
    assert "- pptx:" in result


def test_search_no_match_hints_list_action() -> None:
    tool = create_skill_tool(_registry())

    result = tool.invoke({"action_name": "检索技能", "action": SKILL_ACTION_SEARCH, "query": "quantum-teleport"})

    assert "No matching skills found" in result
    assert "action='list'" in result


# ----------------------------------------------------------------------
# Level 3：技能自带文件
#
# 这一组钉的是"召唤技能后拿不到它的附件与脚本模板"那个 bug：技能目录落在宿主的产品
# 保护范围内，`read` / `shell_execute` 一律被拒，所以正文里的相对链接必须由 `skill`
# 自己的动作兜住（背景见 `app.skills.bundled`）。
# ----------------------------------------------------------------------


def _skill_with_files(tmp_path: Path) -> SkillRegistry:
    root = tmp_path / "demo"
    (root / "scripts").mkdir(parents=True)
    (root / "SKILL.md").write_text("正文", encoding="utf-8")
    (root / "reference.md").write_text("高级用法在这里", encoding="utf-8")
    (root / "scripts" / "run.py").write_text("print(1)", encoding="utf-8")
    (root / "template.docx").write_bytes(b"PK\x03\x04\x00\x00fake")
    registry = SkillRegistry()
    registry.register(
        SkillMetadata(
            name="demo",
            description="带附件的技能",
            instructions="详见 [reference.md](reference.md)。",
            source_path=str(root),
        )
    )
    return registry


def test_list_files_enumerates_bundled_files(tmp_path: Path) -> None:
    tool = create_skill_tool(_skill_with_files(tmp_path))

    result = tool.invoke({"action_name": "看技能附件", "action": SKILL_ACTION_LIST_FILES, "skill_name": "demo"})

    assert "reference.md" in result
    assert "scripts/run.py" in result
    assert "SKILL.md" not in result  # Level 2 已在上下文，不重复列
    assert "read_file" in result


def test_read_file_returns_bundled_content(tmp_path: Path) -> None:
    tool = create_skill_tool(_skill_with_files(tmp_path))

    result = tool.invoke(
        {
            "action_name": "读技能参考",
            "action": SKILL_ACTION_READ_FILE,
            "skill_name": "demo",
            "path": "reference.md",
        }
    )

    assert "## Skill file: demo/reference.md" in result
    assert "高级用法在这里" in result


def test_read_file_supports_utf8_line_pagination(tmp_path: Path) -> None:
    registry = _skill_with_files(tmp_path)
    root = Path(registry.get("demo").source_path)  # type: ignore[union-attr]
    (root / "reference.md").write_text("第一行\n第二行\n第三行\n第四行", encoding="utf-8")
    tool = create_skill_tool(registry)

    result = tool.invoke(
        {
            "action_name": "分页读取技能参考",
            "action": SKILL_ACTION_READ_FILE,
            "skill_name": "demo",
            "path": "reference.md",
            "offset": 1,
            "limit": 2,
        }
    )

    assert "2|第二行" in result
    assert "3|第三行" in result
    assert "第一行" not in result
    assert "第四行" not in result


def test_read_file_long_line_does_not_suggest_copying_reference(tmp_path: Path) -> None:
    registry = _skill_with_files(tmp_path)
    root = Path(registry.get("demo").source_path)  # type: ignore[union-attr]
    (root / "reference.md").write_text("长" * 30_000, encoding="utf-8")
    tool = create_skill_tool(registry)

    result = tool.invoke(
        {
            "action_name": "读取超长技能参考",
            "action": SKILL_ACTION_READ_FILE,
            "skill_name": "demo",
            "path": "reference.md",
        }
    )

    assert "本行共 30000 字符，已截断" in result
    assert "offset/limit" in result
    assert "copy_file" not in result


def test_read_file_rejects_escape_and_names_available_files(tmp_path: Path) -> None:
    (tmp_path / "secret.txt").write_text("凭据", encoding="utf-8")
    tool = create_skill_tool(_skill_with_files(tmp_path))

    escaped = tool.invoke(
        {
            "action_name": "越权读取",
            "action": SKILL_ACTION_READ_FILE,
            "skill_name": "demo",
            "path": "../secret.txt",
        }
    )
    missing = tool.invoke(
        {
            "action_name": "读不存在的文件",
            "action": SKILL_ACTION_READ_FILE,
            "skill_name": "demo",
            "path": "nope.md",
        }
    )

    assert "凭据" not in escaped
    assert escaped.startswith("Error:")
    # 找不到时把清单给出去，模型下一轮就不用猜了。
    assert "reference.md" in missing


def test_read_file_on_binary_points_at_copy(tmp_path: Path) -> None:
    tool = create_skill_tool(_skill_with_files(tmp_path))

    result = tool.invoke(
        {
            "action_name": "读模板",
            "action": SKILL_ACTION_READ_FILE,
            "skill_name": "demo",
            "path": "template.docx",
        }
    )

    assert "copy_file" in result


def test_file_actions_require_name_and_path(tmp_path: Path) -> None:
    tool = create_skill_tool(_skill_with_files(tmp_path))

    assert tool.invoke({"action_name": "缺技能名", "action": SKILL_ACTION_LIST_FILES}) == (
        SKILL_FILE_MISSING_NAME_ERROR
    )
    assert tool.invoke({"action_name": "缺路径", "action": SKILL_ACTION_READ_FILE, "skill_name": "demo"}) == (
        SKILL_FILE_MISSING_PATH_ERROR
    )


def test_load_carries_bundled_file_manifest(tmp_path: Path) -> None:
    """load 的正文里带上附件清单——否则模型只能拿 `reference.md` 去 `read`。"""
    tool = create_skill_tool(_skill_with_files(tmp_path))

    result = tool.invoke({"action_name": "加载技能", "action": SKILL_ACTION_LOAD, "skill_name": "demo"})

    assert "详见 [reference.md](reference.md)。" in result
    assert "scripts/run.py" in result
    assert "不在工作区" in result


def test_copy_file_writes_bytes_through_gateway(tmp_path: Path, monkeypatch) -> None:
    """脚本/模板复制：字节原样经宿主网关落到工作区，默认沿用技能内的相对路径。"""
    calls: list[tuple[str, bytes]] = []

    class _Proxy:
        def __init__(self, *_args, **_kwargs) -> None:
            pass

        async def file_write_bytes(self, path: str, data: bytes, thread_id=None) -> None:
            calls.append((path, data))

    monkeypatch.setattr("app.security_proxy.RustSecurityProxy", _Proxy)
    tool = create_skill_tool(_skill_with_files(tmp_path))

    result = asyncio.run(
        tool.ainvoke(
            {
                "action_name": "取脚本",
                "action": SKILL_ACTION_COPY_FILE,
                "skill_name": "demo",
                "path": "scripts/run.py",
            }
        )
    )

    assert calls == [("scripts/run.py", b"print(1)")]
    assert "scripts/run.py" in result


def test_copy_file_honours_explicit_dest_and_keeps_binary_intact(tmp_path: Path, monkeypatch) -> None:
    calls: list[tuple[str, bytes]] = []

    class _Proxy:
        def __init__(self, *_args, **_kwargs) -> None:
            pass

        async def file_write_bytes(self, path: str, data: bytes, thread_id=None) -> None:
            calls.append((path, data))

    monkeypatch.setattr("app.security_proxy.RustSecurityProxy", _Proxy)
    tool = create_skill_tool(_skill_with_files(tmp_path))

    asyncio.run(
        tool.ainvoke(
            {
                "action_name": "取模板",
                "action": SKILL_ACTION_COPY_FILE,
                "skill_name": "demo",
                "path": "template.docx",
                "dest": "out/模板.docx",
            }
        )
    )

    # 二进制必须逐字节过去：走文本通道会被编码毁掉，这也是网关新增 base64 的理由。
    assert calls == [("out/模板.docx", b"PK\x03\x04\x00\x00fake")]


def test_copy_file_accepts_multi_megabyte_skill_image(tmp_path: Path, monkeypatch) -> None:
    image = b"\x89PNG\r\n\x1a\n" + bytes(2_200_000)
    registry = _skill_with_files(tmp_path)
    assets = tmp_path / "demo" / "assets" / "skill"
    assets.mkdir(parents=True)
    (assets / "theme-style-grid.png").write_bytes(image)
    calls: list[tuple[str, int]] = []

    class _Proxy:
        def __init__(self, *_args, **_kwargs) -> None:
            pass

        async def file_write_bytes(self, path: str, data: bytes, thread_id=None) -> None:
            calls.append((path, len(data)))

    monkeypatch.setattr("app.security_proxy.RustSecurityProxy", _Proxy)
    tool = create_skill_tool(registry)

    result = asyncio.run(
        tool.ainvoke(
            {
                "action_name": "复制主题示例",
                "action": SKILL_ACTION_COPY_FILE,
                "skill_name": "demo",
                "path": "assets/skill/theme-style-grid.png",
                "dest": "out/theme-style-grid.png",
            }
        )
    )

    assert calls == [("out/theme-style-grid.png", len(image))]
    assert "已把技能" in result


def test_copy_file_refuses_escape_without_touching_gateway(tmp_path: Path, monkeypatch) -> None:
    (tmp_path / "secret.txt").write_text("凭据", encoding="utf-8")
    called = False

    class _Proxy:
        def __init__(self, *_args, **_kwargs) -> None:
            pass

        async def file_write_bytes(self, *_args, **_kwargs) -> None:
            nonlocal called
            called = True

    monkeypatch.setattr("app.security_proxy.RustSecurityProxy", _Proxy)
    tool = create_skill_tool(_skill_with_files(tmp_path))

    result = asyncio.run(
        tool.ainvoke(
            {
                "action_name": "越权复制",
                "action": SKILL_ACTION_COPY_FILE,
                "skill_name": "demo",
                "path": "../secret.txt",
            }
        )
    )

    assert result.startswith("Error:")
    assert called is False
