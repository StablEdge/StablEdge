"""Agent Team 运行时常量。"""

from __future__ import annotations

from app.tools.delegate_constants import SUBAGENT_CAPABILITY_OPERABLE, SUBAGENT_CAPABILITY_READONLY

TEAM_MEMBER_TOOL_NAME = "team_member"
TEAM_MODE_SIGNATURE = "agent:team"

#: 负责人与成员共用的提示词管线 id（``prompts/modes`` 注册表的键）。
PIPELINE_TEAM = "team"

CAPABILITY_READONLY = SUBAGENT_CAPABILITY_READONLY
CAPABILITY_OPERABLE = SUBAGENT_CAPABILITY_OPERABLE

#: 成员在子代理实例表里的实例 id 前缀；宿主限制实例 id 不超过 128 字节。
MEMBER_INSTANCE_PREFIX = "team:"

#: 成员向负责人提问的工具；问完这一轮就交回，负责人回答后再派给他接着做。
ASK_LEAD_TOOL_NAME = "ask_lead"

#: 角色自己的长期记忆（宿主 ``team.db``）；负责人和成员始终带着，不用勾选。
ROLE_MEMORY_TOOL_NAME = "role_memory"
ROLE_MEMORY_ROUTE = "/secure/team/role-memory"
#: 系统提示里角色记忆摘要的字符上限（取最近的），以及每轮快照缓存的条数。
ROLE_MEMORY_PROMPT_CHARS = 3000
ROLE_MEMORY_SNAPSHOT_CACHE = 256

#: 角色经验（宿主 ``team.db``）：派活时附上几条；记新经验前拿几条相近的去比；判断要不要合并的模型调用超时（秒）；
#: 等着验收的心得最多留多少份。
ROLE_EXPERIENCE_ROUTE = "/secure/team/role-experience"
EXPERIENCE_ATTACH_LIMIT = 3
EXPERIENCE_CANDIDATE_LIMIT = 5
EXPERIENCE_DECIDE_TIMEOUT_SECONDS = 60
EXPERIENCE_PENDING_MAX = 256

#: 角色私有资料：``<user_root>/team/roles/<角色 id>/knowledge/``，解析结果放在旁边（与宿主 ``team::constants`` 一致）。
ROLE_KNOWLEDGE_TOOL_NAME = "role_knowledge"
ROLE_DATA_DIR = "team/roles"
KNOWLEDGE_DIR = "knowledge"
KNOWLEDGE_INDEX_FILE = "knowledge.index.json"
KNOWLEDGE_CACHE_DIR = "knowledge.cache"
#: 正文切段的字符数；一次搜索返回几段、每段摘录多少字；一次最多读几段。
KNOWLEDGE_SEGMENT_CHARS = 800
KNOWLEDGE_SEARCH_LIMIT = 8
KNOWLEDGE_SNIPPET_CHARS = 200
KNOWLEDGE_READ_MAX_SEGMENTS = 5

#: 负责人等成员交回、验收卡片的工具；成员交付的工具。
TEAM_WAIT_TOOL_NAME = "team_wait"
TEAM_TASK_TOOL_NAME = "team_task"
SUBMIT_TASK_TOOL_NAME = "submit_task"
TEAM_TASK_ROUTE = "/secure/team/task"

#: ``team_member`` 的两种动作：派活（新卡片或接着某张卡片）与给正在干活的成员补充要求。
MEMBER_ACTION_ASSIGN = "assign"
MEMBER_ACTION_STEER = "steer"

#: ``team_wait`` 一次最多等多久（秒），超时就交回各成员的进度。
TEAM_WAIT_DEFAULT_SECONDS = 300
TEAM_WAIT_MIN_SECONDS = 10
TEAM_WAIT_MAX_SECONDS = 900
#: 后台成员多久看一次负责人这一轮是否还在。
RUN_WATCH_INTERVAL_SECONDS = 1.0
#: 交回负责人的进度与交付说明的字符上限。
TASK_DOING_CHARS = 120
TASK_SUMMARY_CHARS = 4000

#: 团队快照里这一轮开始的时刻（秒）；预算 0 表示不限。
ROUND_STARTED_KEY = "round_started_at"
BUDGET_UNLIMITED = 0

#: ``team_wait`` 返回的事件类型。
EVENT_DELIVERED = "delivered"
EVENT_QUESTION = "question"
EVENT_FAILED = "failed"
EVENT_CANCELLED = "cancelled"
EVENT_USER_MESSAGE = "user_message"
#: 成员之间的一问一答：跟着下一次 ``team_wait`` 交回，不唤醒负责人。
EVENT_CONSULT = "consult"

#: 成员问同事、回答同事提问的工具；一张卡片最多问几次，等正忙的同事回答最多几秒。
ASK_COLLEAGUE_TOOL_NAME = "ask_colleague"
REPLY_COLLEAGUE_TOOL_NAME = "reply_colleague"
CONSULT_MAX_PER_CARD = 3
CONSULT_WAIT_SECONDS = 300

#: 只在办公室对话里出现的工具；普通对话的工具面里去掉。
TEAM_ONLY_TOOLS: frozenset[str] = frozenset(
    {TEAM_MEMBER_TOOL_NAME, TEAM_WAIT_TOOL_NAME, TEAM_TASK_TOOL_NAME, ROLE_MEMORY_TOOL_NAME, ROLE_KNOWLEDGE_TOOL_NAME}
)

#: 成员自己那一份、按成员 id 绑定的团队工具；成员子图里不当作「办公室外」去掉。
MEMBER_OWN_TOOLS: frozenset[str] = frozenset({ROLE_MEMORY_TOOL_NAME, ROLE_KNOWLEDGE_TOOL_NAME})

#: 负责人在角色白名单之外始终能用的工具。
LEAD_EXTRA_TOOLS: frozenset[str] = frozenset(
    {
        TEAM_MEMBER_TOOL_NAME,
        TEAM_WAIT_TOOL_NAME,
        TEAM_TASK_TOOL_NAME,
        ROLE_MEMORY_TOOL_NAME,
        ROLE_KNOWLEDGE_TOOL_NAME,
        "ask_user",
    }
)

#: 角色白名单里的工具 id → 真实工具名。与宿主 ``team::constants`` 的档位工具集一一对应；
#: 只读角色拿到的动作由 ``READONLY_ACTIONS`` 收窄。用户的长期记忆与对话记录（memory / conversation）
#: 不给团队，库里残留的旧 id 在这里没有映射，不会被授予。
ROLE_TOOL_GRANTS: dict[str, tuple[str, ...]] = {
    "text_file": ("text_file",),
    "office": ("office",),
    "pdf_read": ("pdf_read",),
    "web_search": ("web_search",),
    "fetch_page": ("fetch_page",),
    "browser": ("browser",),
    "analyze_image": ("analyze_image", "analyze_images", "view_image"),
    "calculator": ("calculator",),
    "skill": ("skill",),
    "terminal": ("terminal",),
    "take_screenshot": ("take_screenshot",),
    "creative_image": ("creative_image", "list_image_model_capabilities", "get_image_model_capability_detail"),
    "skill_install": ("skill_install",),
    "secret_env": ("secret_env",),
    "artifact_report": ("artifact_report",),
    "rule_proposal": ("rule_proposal",),
}

#: 只读角色也拿完整动作的工具（与研究子代理一致，浏览器的点击/表单仍走审批）。
READONLY_FULL_TOOLS: frozenset[str] = frozenset({"browser"})

#: `worker_done.answer` 的字符上限；办公室群聊把它当成员发言显示，负责人拿到的是全文。
MEMBER_RESULT_PREVIEW_CHARS = 4000

#: 用户 @ 成员时，sidecar 代负责人派出的调用 id 前缀。
DIRECT_CALL_PREFIX = "direct-"

#: 派活时附带的群聊记录：保留的条数、单条与总字符上限。
GROUP_LOG_MAX_ENTRIES = 60
GROUP_LOG_ENTRY_CHARS = 800
GROUP_LOG_TOTAL_CHARS = 6000
GROUP_USER_SPEAKER = "用户"
