"""同事名单的通用上限（D12b 从 ``share_constants`` 挪出）：@同事 的请求字段与转发收件人共用，与 shares 冻结契约一致。"""

from __future__ import annotations

#: 一次最多带几位同事（@ chip、转发收件人）。
COLLEAGUE_NAMES_MAX = 20
#: 单个同事显示名的字符上限。
COLLEAGUE_NAME_MAX_CHARS = 64
