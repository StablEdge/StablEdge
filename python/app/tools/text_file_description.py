"""text_file 工具的 description：基础用法 + 终端日志检索（从 system prompt 的终端日志段挪过来）。"""

from app.tools.terminal_log_constants import (
    TERMINAL_LOG_HIDDEN_CODE,
    TERMINAL_LOG_RELATIVE_DIR,
    TERMINAL_LOG_SEARCH_DIR,
)

#: 搜索范围说明：与宿主 /secure/search 的固定排除名单（search/constants.rs）一致。
SEARCH_SCOPE_NOTE = (
    "Search includes files ignored by .gitignore and dot files, but always skips big directories such as "
    ".git, node_modules, target, dist and build; to search inside one, point path into it."
)

_BASICS = (
    "Unified text file tool for plain-text files only. action='read' reads (use files to read several at once), "
    "'search' searches, 'create' creates, 'modify' replaces a unique old_text with new_text in place. "
    "For several non-adjacent changes in one file, pass an edits array in a single call (each old_text unique and "
    "non-overlapping); to delete text use delete_text, never an empty new_text. "
    "Write the action and path arguments first, then the content. "
    f"{SEARCH_SCOPE_NOTE}"
)

TERMINAL_LOGS_GUIDE = f"""\
Terminal logs (read-only, text_file only): every terminal's output is logged under {TERMINAL_LOG_RELATIVE_DIR} \
in the current project (each member project in a composite workspace): your persistent terminals and \
oversized oneshot output, terminals the user opened in the terminal panel, and terminals of other windows \
and conversations.
- term-<ms timestamp>-<seq>.txt is a persistent terminal (including user terminals); its first line \
[stabledge terminal] owner=user|agent kind=... shell=... cwd=... tells who opened it. oneshot-<call id>.txt \
holds the full output of an oversized oneshot command.
- List: text_file(action="search", path="{TERMINAL_LOG_SEARCH_DIR}", mode="files", query=".txt"). Locate: \
text_file(action="search", path=..., query=..., context=...). Page through: text_file(action="read", path=..., \
offset=..., limit=...).
- Do not read logs through terminal (commands that mention .stabledge are blocked) and do not re-run a command \
just to see its full output.
- Secrets in logs are already replaced with [REDACTED]; never try to recover them.
- If the user turned off "Allow Agent to read my terminal logs", user terminals are hidden from listings and \
reading one returns {TERMINAL_LOG_HIDDEN_CODE}; only your own command logs remain, so ask the user to paste the \
output or turn the setting back on."""

TEXT_FILE_TOOL_DESCRIPTION = f"{_BASICS}\n\n{TERMINAL_LOGS_GUIDE}"

__all__ = ["SEARCH_SCOPE_NOTE", "TERMINAL_LOGS_GUIDE", "TEXT_FILE_TOOL_DESCRIPTION"]
