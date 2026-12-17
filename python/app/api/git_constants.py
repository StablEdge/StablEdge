"""`/api/v1/git` 的字面量（与宿主 `git_ops/suggest_constants.rs` 一致）。"""

from __future__ import annotations

KIND_COMMIT = "commit"
KIND_MERGE_REQUEST = "merge_request"

# 宿主已截断；这里再兜一层，防止异常输入撑爆上下文。
DIFF_MAX_CHARS = 48_000
LIST_MAX_ITEMS = 300
CONVENTION_MAX_CHARS = 2_500
TRUNCATED_MARKER = "\n… (truncated)\n"

SUGGEST_TIMEOUT_SEC = 60.0
COMMIT_MAX_TOKENS = 400
MERGE_REQUEST_MAX_TOKENS = 1_200
CACHE_NAMESPACE = "git-suggest"
REQUEST_ROLE = "git_suggest"

PROMPT_COMMIT = (
    "你在为一次 git 提交起草提交信息。只输出提交信息本身，不要解释，不要用代码块包裹。"
    "风格按以下优先级确定：仓库提交规范（若提供）→ 最近提交的实际风格（是否使用"
    " Conventional Commits、中文还是英文）→ 简洁的一句话。"
    "语言跟随最近提交的语言；没有提交历史时使用界面语言（{ui_locale}）。"
    "第一行是不超过 72 个字符的摘要；改动较多时空一行再写要点。"
    "只发了文件名的文件内容未提供，不要猜测其内容。"
)
PROMPT_MERGE_REQUEST = (
    "你在为一个合并请求起草描述。只输出描述正文（Markdown），不要输出标题，不要用代码块包裹整段。"
    "根据提交列表和改动摘要说明这次改动做了什么、为什么、需要评审注意什么。"
    "语言跟随提交列表的语言；无法判断时使用界面语言（{ui_locale}）。"
)

SECTION_CONVENTIONS = "## 仓库提交规范"
SECTION_RECENT = "## 最近提交"
SECTION_COMMITS = "## 本分支的提交"
SECTION_DIFF = "## 改动"
SECTION_NAMES_ONLY = "## 只提供文件名的文件"
SECTION_TRUNCATED = "（部分内容因长度上限被截断）"
