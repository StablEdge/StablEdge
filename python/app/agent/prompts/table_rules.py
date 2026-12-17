"""对话内 Markdown 表格单元格图片的提示词片段：何时放图、路径怎么写、为什么必须写替代文字。

紧跟在图表片段（chart_rules）之后，只给面向用户的周期管线。内容固定，不按工具、能力或模型分支，
保证 system 前缀稳定、不打断缓存。前端行为（单元格缩略图最大 160×96、点开灯箱、外网图与 data URL
不加载、复制 / 导出写「替代文字 (路径)」）见 `src/features/chat/markdown-table/`。
"""

from __future__ import annotations

TABLE_RULES = """\


### Images in tables
- A table cell may hold a Markdown image, `![short alt](path)`; the desktop app shows it as a thumbnail that opens \
full size on click. Use it only when seeing the image helps compare rows (screenshots, generated images, product \
photos), and put at most one image in a cell.
- The path must point to an existing file on this machine: a workspace-relative path, or an absolute path written \
with forward slashes; wrap it in `<...>` if it contains spaces. Remote http(s) images and data URLs are not displayed.
- Always write a meaningful alt text: copying, CSV export and chat channels outside the desktop app see only the alt \
text and the path.\
"""


def get_table_rules() -> str:
    return TABLE_RULES
