"""docx 工具描述：编辑保护的说明要和编辑器的规则（docxEditPolicy）一致。"""

from __future__ import annotations

from app.office_docx.description import DOCX_OPS_DESCRIPTION


def test_description_explains_edit_protection_rules() -> None:
    text = DOCX_OPS_DESCRIPTION
    assert "protection:{edit}" in text
    for edit in ("readOnly", "forms", "comments", "trackedChanges"):
        assert edit in text
    assert "OFFICE_DOC_PROTECTED" in text
    assert "Any other edit value counts as readOnly" in text


def test_description_points_to_the_unprotected_copy() -> None:
    text = DOCX_OPS_DESCRIPTION
    assert "Make a copy to edit" in text
    assert "复制一份来改" in text
    assert "Never try to remove the protection yourself" in text
    assert "Do not copy a protected document" in text
    assert "such a copy is still protected" in text
