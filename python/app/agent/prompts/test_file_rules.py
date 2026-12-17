"""file_rules 提示词回归：单个 <file_rules> 块、就地编辑、图片两种变体、只读变体。"""

from __future__ import annotations

from app.agent.prompts.file_rules import LARGE_FILE_SKELETON_THRESHOLD_LINES, get_file_rules, get_read_rules


def test_output_rules_teach_in_place_edit() -> None:
    text = get_file_rules()
    # 就地编辑：必须教统一工具的 modify action 直接改源文件。
    assert "text_file.modify" in text
    assert "in place" in text
    assert "text_file.create" in text
    assert "Never create or edit text files through terminal" in text
    assert "file_read" not in text
    assert "file_list" not in text


def test_file_rules_is_single_block() -> None:
    text = get_file_rules()
    assert text.startswith("<file_rules>")
    assert text.endswith("</file_rules>")
    assert text.count("<file_rules>") == 1
    assert "\n\n" not in text


def test_output_rules_drop_in_out_and_path_secrecy() -> None:
    text = get_file_rules()
    # 不再出现 out/ 中转目录指引。
    assert "out/" not in text


def test_get_file_rules_accepts_legacy_conversations_dir_arg() -> None:
    # 兼容旧调用签名（参数已不参与输出，但调用点仍传入）。
    assert get_file_rules(conversations_dir="/tmp/whatever")


def test_large_file_rules_teach_skeleton_then_incremental() -> None:
    """超大文件分段写入指引：骨架 create + modify 增量补全。"""
    text = get_file_rules()
    assert str(LARGE_FILE_SKELETON_THRESHOLD_LINES) in text
    assert "create a skeleton first" in text
    assert "modify calls" in text
    assert "no placeholder is left" in text


def test_binary_and_table_rules() -> None:
    text = get_file_rules()
    assert "PDF → pdf_read" in text
    assert 'office(action="read_content")' in text
    assert "openpyxl only" in text
    assert "xlsxwriter" in text


def test_image_rule_variants() -> None:
    native = get_file_rules(supports_multimodal=True)
    assert "images → view_image" in native
    assert "analyze_image" not in native
    tool = get_file_rules(supports_multimodal=False)
    assert "analyze_image / analyze_images" in tool
    assert "view_image" not in tool


def test_read_rules_are_read_only() -> None:
    text = get_read_rules(supports_multimodal=True)
    assert text.startswith("<file_rules>")
    assert "pdf_read" in text
    assert "view_image" in text
    assert "text_file.modify" not in text
    assert "terminal.execute" not in text
