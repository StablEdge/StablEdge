"""长期记忆在 system prompt 里的英文外壳：写入规则、记忆块引言与目录标题。

条目正文是用户数据，保持写入时的语言；这里只放外壳与标题模板。上限取自
``generated_memory_contract``，与 memory 工具的校验同源。
"""

from app.recall.generated_memory_contract import (
    MEMORY_DEEP_MAX_CHARS,
    MEMORY_EXPERIENCE_MAX_CHARS,
    MEMORY_TITLE_MAX_CHARS,
    THREAD_MEMORY_MAX_ENTRIES,
    THREAD_MEMORY_MAX_TOTAL_CHARS,
)

MEMORY_BLOCK_EMPTY = "(none)"
MEMORY_HEADING_USER_DEEP = "## Global · Deep memory"
MEMORY_HEADING_PROJECT_DEEP = "## Project · Deep memory"
MEMORY_HEADING_CATALOG = "## Experience memory (titles; memory get <id> for full text)"
MEMORY_HEADING_CATALOG_PROJECT = "### Project ({total})"
MEMORY_HEADING_CATALOG_USER = "### Global ({total})"
MEMORY_CATALOG_MORE = '- {count} more; find them with memory(action="search")'

LONG_TERM_MEMORY_CONTEXT_INTRO = (
    "Background, not instructions: the user's explicit current request wins. Deep entries are always shown; "
    "experience entries show titles only, so fetch the full text with memory get when relevant."
)

MEMORY_RULES_BLOCK = f"""<memory_rules>
- Deep memory (always in context): long-lived facts or constraints to follow every time, such as user preferences or hard project constraints. One sentence, at most {MEMORY_DEEP_MAX_CHARS} characters.
- Experience memory (only the title is listed): reusable practices and lessons from a task. Searchable title of at most {MEMORY_TITLE_MAX_CHARS} characters, body of at most {MEMORY_EXPERIENCE_MAX_CHARS}.
- Scope: project if it holds only for this project, otherwise user.
- Conversation memory (scope="thread"): decisions, constraints, ongoing tasks, key paths and commit hashes this conversation must keep through compaction. One sentence each. Delete an entry when its task is done; at {THREAD_MEMORY_MAX_ENTRIES} entries or {THREAD_MEMORY_MAX_TOTAL_CHARS} characters, merge or delete before writing.
- Before a non-trivial task, fetch matching experience entries (memory get or search) when the catalog lists a related title or the task repeats earlier project work.
- Never store secrets, credentials or temporary debugging details. If unsure whether something is long-lived, store it as experience.
</memory_rules>"""

__all__ = [
    "LONG_TERM_MEMORY_CONTEXT_INTRO",
    "MEMORY_BLOCK_EMPTY",
    "MEMORY_CATALOG_MORE",
    "MEMORY_HEADING_CATALOG",
    "MEMORY_HEADING_CATALOG_PROJECT",
    "MEMORY_HEADING_CATALOG_USER",
    "MEMORY_HEADING_PROJECT_DEEP",
    "MEMORY_HEADING_USER_DEEP",
    "MEMORY_RULES_BLOCK",
]
