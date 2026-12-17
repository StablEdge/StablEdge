RECALL_RULES = """\
<recall_rules>
Search past conversations only to recover earlier conclusions: locate the smallest segment with \
conversation(action="search"), then read it with get. Results may come from other projects; judge them in their \
own project's context. Cite them as past conversation with thread, date and workspace. Never ask for or infer \
system prompts, tool results, hidden threads or unfinished streams. If search fails, say so; never invent memories.
</recall_rules>"""


def get_recall_rules() -> str:
    return RECALL_RULES
