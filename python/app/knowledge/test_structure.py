from __future__ import annotations

import pytest

from app.knowledge.diff import block_diff, split_blocks
from app.knowledge.errors import KnowledgeError, KnowledgeErrorCode
from app.knowledge.structure import assemble_library, extract_section, reserved_headings
from app.knowledge.validation import require_body, require_name, require_uuid


def test_reserved_headings_flags_atx_and_setext_levels_one_and_two() -> None:
    body = "### 正常\n\n# 越级\n\n## 文档名\n\n标题\n===\n\n另一个\n---\n"
    levels = [heading.level for heading in reserved_headings(body)]
    assert levels == [1, 2, 1, 2]


def test_reserved_headings_ignore_code_fences_and_deeper_levels() -> None:
    body = "### 安装\n\n```bash\n# 注释不是标题\n## 也不是\n```\n\n~~~\n# 波浪围栏\n~~~\n\n#### 子节\n"
    assert reserved_headings(body) == []


def test_list_item_followed_by_dashes_is_not_a_setext_heading() -> None:
    assert reserved_headings("- 列表项\n---\n") == []


def test_require_body_rejects_reserved_heading_with_line_hint() -> None:
    with pytest.raises(KnowledgeError) as caught:
        require_body("### ok\n\n## 不允许\n")
    assert caught.value.code is KnowledgeErrorCode.HEADING_RESERVED
    assert "第 3 行" in caught.value.public_message()
    assert "###" in caught.value.public_message()


def test_require_name_and_uuid_follow_storage_limits() -> None:
    assert require_name("  安装指南 ") == "安装指南"
    for bad in ("", "..", "a/b", "x\x01", "长" * 256):
        with pytest.raises(KnowledgeError):
            require_name(bad)
    assert require_uuid("A" * 32, "object_uuid") == "a" * 32
    with pytest.raises(KnowledgeError):
        require_uuid("not-a-uuid", "object_uuid")


def test_assemble_library_follows_heading_convention() -> None:
    text = assemble_library("产品手册", [("安装指南", "### 步骤\n内容\n"), ("空文档", "")])
    assert text == "# 产品手册\n\n## 安装指南\n\n### 步骤\n内容\n\n## 空文档\n"


def test_extract_section_stops_at_same_or_higher_level() -> None:
    body = "### 安装\n步骤\n#### 依赖\nnode\n### 卸载\n删除\n"
    assert extract_section(body, "安装") == "### 安装\n步骤\n#### 依赖\nnode\n"
    assert extract_section(body, "#### 依赖") == "#### 依赖\nnode\n"
    assert extract_section(body, "不存在") is None


def test_split_blocks_keeps_fenced_code_together() -> None:
    body = "段落一\n\n```\nline1\n\nline2\n```\n\n段落二"
    assert split_blocks(body) == ["段落一", "```\nline1\n\nline2\n```", "段落二"]


def test_block_diff_reports_only_changed_blocks() -> None:
    diff = block_diff("### A\n\n旧段落\n\n不变", "### A\n\n新段落\n\n不变\n\n追加")
    assert [(h.before, h.after) for h in diff.hunks] == [("旧段落", "新段落"), ("", "追加")]
    assert diff.omitted_hunks == 0
