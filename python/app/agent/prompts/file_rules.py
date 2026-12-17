"""File handling rules — which tool reads which file type, table libraries, in-place edits.

具体调用细节（edits 数组、delete_text、pdf_read 的 profile 字段、view_image 张数上限、rule_proposal
的 target_path / member_id）在对应工具的 description 里，这里不重复。
"""

from __future__ import annotations

# 大文件分段写入阈值（行）：预计产出超过该行数的文本文件，要求 agent 先用
# text_file.create 写骨架、再用 text_file.modify 分段补全。单次超大 create 的
# token 流可能长时间静默，是 dev 实测超时中断的高发场景（问题 3）。
LARGE_FILE_SKELETON_THRESHOLD_LINES = 200

FILE_RULES_TAG = "file_rules"

# 图片读取规则按 agent 模型能力分支（与 mode_policy.filter_tools_by_vision 的工具面
# 一致）：多模态模型只看到 view_image，非多模态模型只看到 analyze_image(s)。
_IMAGE_RULE_NATIVE_VISION = (
    "images → view_image (images attached by the user or returned by screenshot tools are already visible)"
)
_IMAGE_RULE_VISION_TOOL = "images → analyze_image / analyze_images (several images at once)"

_BINARY_RULE = (
    "- Binary files: never read them with text_file. PDF → pdf_read; Word / Excel / PowerPoint → "
    'office(action="read_content"); {image_rule}.'
)
_BATCH_RULE = (
    "- Batch of similar files: read them yourself in a loop rather than one subagent per file; check the first "
    "file's quality profile (text vs scanned) and use the same mode for the rest."
)
_TABLE_RULE = "- Excel: openpyxl only. pandas only for CSV. Never use xlrd or xlsxwriter."
_OUTPUT_RULE = (
    "- Edit existing text files in place with text_file.modify; create new ones with text_file.create. Never "
    "create or edit text files through terminal. Generate binary files (xlsx, images, pdf) with Python via "
    "terminal.execute."
)
_LARGE_FILE_RULE = (
    f"- For a text file longer than about {LARGE_FILE_SKELETON_THRESHOLD_LINES} lines, create a skeleton first, "
    f"then fill it in with modify calls of at most about {LARGE_FILE_SKELETON_THRESHOLD_LINES} lines each, "
    "and check no placeholder is left."
)
_REPORT_RULE = "- When done, say which files you changed and how."


def _image_read_rule(supports_multimodal: bool) -> str:
    return _IMAGE_RULE_NATIVE_VISION if supports_multimodal else _IMAGE_RULE_VISION_TOOL


def _block(lines: list[str]) -> str:
    return "\n".join([f"<{FILE_RULES_TAG}>", *lines, f"</{FILE_RULES_TAG}>"])


def get_file_rules(conversations_dir: str = "", *, supports_multimodal: bool = False) -> str:
    """可写工具面的文件规则（单个 <file_rules> 块）；conversations_dir 仅为兼容旧调用签名。"""
    binary = _BINARY_RULE.format(image_rule=_image_read_rule(supports_multimodal))
    return _block([binary, _BATCH_RULE, _TABLE_RULE, _OUTPUT_RULE, _LARGE_FILE_RULE, _REPORT_RULE])


def get_read_rules(*, supports_multimodal: bool = False) -> str:
    """只读工具面(subagent 管线)的文件规则:仅读取口径。

    与 ``get_file_rules`` 同源维护:子代理没有 terminal.execute / 写 action,
    注入写盘与命令兜底规则只会诱导模型调用不存在的工具,故单独给出
    收窄版(强制性要求:管线注入面与工具面一致)。
    """
    binary = _BINARY_RULE.format(image_rule=_image_read_rule(supports_multimodal))
    return _block([binary, _BATCH_RULE])
