"""Constants for subagent delegation tools."""

from app.agent.eventbus.names import CUSTOM_EVENT_WORKER_DONE

#: 子代理结束（成功、失败、没开跑就收尾）时外发的事件名，卡片据此收尾；真源在 ``eventbus.names``，0.4.7 删转导出。
SUBAGENT_EVENT_WORKER_DONE = CUSTOM_EVENT_WORKER_DONE

SUBAGENT_TOOL_NAME = "subagent_tool"
#: 子代理工具的旧名：改造前主流同样按子代理 run 登记它（后代事件不进父流），
#: 总线下由 ``tool_bus.WORKER_TOOL_SCOPES`` 沿用。
LEGACY_SUBAGENT_TOOL_NAME = "subagent"
#: 子代理子对话 ID 的命名空间（``child_conversation_id`` 的 kind，进 wire / 缓存键，值不能改）。
SUBAGENT_CONVERSATION_KIND = "subagent"
#: 子树事件转发时附加的 ``role``（前端按它区分子代理与团队成员）。
ROLE_SUBAGENT = "subagent"
#: 单个对话的子代理并发上限（每轮派发与后台同时在跑），也是设置页可调的最大值。
SUBAGENT_MAX_PARALLEL_CALLS = 6
#: 宿主沙箱池大小（`git_worktree::sandbox::POOL_SIZE`，值必须一致）：每个仓库的槽位数，全应用共用。
#: 比单个对话上限大：多个对话同时派可写子代理时不必互相排队。
SUBAGENT_SANDBOX_POOL_SIZE = 12
SUBAGENT_MAX_BACKGROUND = 6
SUBAGENT_BACKGROUND_EVENT_LIMIT = 2000
SUBAGENT_BACKGROUND_KEEP_SECONDS = 600
SUBAGENT_BACKGROUND_POLL_MAX_MS = 25_000
#: 认领后等对方确认送达的时限；超时没确认就当没送出去，结论回到待送达，可以重新认领。
SUBAGENT_BACKGROUND_CLAIM_LEASE_SECONDS = 120

#: 排队派发（#26）：direct 直写名额被占、后台名额满时排队等，轮到了自动开始。
#: 等到上限仍没轮到就按原错误码（direct_busy / background_limit）结束；后台排队另有长度上限，满了直接报原错误。
SUBAGENT_DIRECT_QUEUE_MAX_WAIT_SECONDS = 900
SUBAGENT_BACKGROUND_QUEUE_MAX_WAIT_SECONDS = 1800
SUBAGENT_BACKGROUND_QUEUE_MAX_LENGTH = 6
#: 排队的人至少隔这么久自己重查一次名额：名额从没叫醒队列的路径让出来时也不会干等到超时。
SUBAGENT_QUEUE_RECHECK_SECONDS = 5.0
#: 排队的 ``waiting_for``：等前一个 direct 可写子代理结束 / 等后台子代理名额。
SUBAGENT_WAITING_FOR_DIRECT = "direct_operator"
SUBAGENT_WAITING_FOR_BACKGROUND = "background_slot"
#: operator 取宿主实例租约（#26 ④）：只对 5xx 与「租约被占用」的 409 重试，其余 4xx 不重试。
#: 这是**重试次数**（不含首次调用）：最多共调用 ``SUBAGENT_LEASE_RETRIES + 1`` 次。
SUBAGENT_LEASE_RETRIES = 3
SUBAGENT_LEASE_RETRY_BACKOFF_SECONDS = 0.5
#: 宿主租约被占用时的 409 文案（``subagent_state::actions::acquire``，值必须一致）。
SUBAGENT_LEASE_BUSY_TEXT = "subagent instance is already running"

#: 子任务卡片标题的长度上限；模型没给 title 时也按它截 task 开头。
SUBAGENT_TITLE_MAX_CHARS = 80
SUBAGENT_ACTION_LIST = "list"
SUBAGENT_ACTION_RUN = "run"
SUBAGENT_ACTION_RESET = "reset"
#: 运行中补充要求（方案 §2.2）、交付后追问与回答提问（§2.5）。
SUBAGENT_ACTION_STEER = "steer"
SUBAGENT_ACTION_MESSAGE = "message"
SUBAGENT_ACTION_REPLY = "reply"
SUBAGENT_DIALOG_ACTIONS = frozenset({SUBAGENT_ACTION_STEER, SUBAGENT_ACTION_MESSAGE, SUBAGENT_ACTION_REPLY})
#: 会跑起一个子代理的动作：占每轮派发名额。
SUBAGENT_SPAWN_ACTIONS = frozenset({SUBAGENT_ACTION_RUN, SUBAGENT_ACTION_MESSAGE})

#: 主 Agent 的分支工作流（方案 §2.4.2）；子代理工具面里没有 subagent_tool，天然只有主 Agent 能用。
SUBAGENT_ACTION_BRANCH_CREATE = "branch_create"
SUBAGENT_ACTION_BRANCH_MERGE = "branch_merge"
SUBAGENT_ACTION_BRANCH_DELETE = "branch_delete"
SUBAGENT_ACTION_BRANCH_LIST = "branch_list"
SUBAGENT_ACTION_INTEGRATION_APPLY = "integration_apply"
SUBAGENT_BRANCH_ACTIONS = frozenset(
    {
        SUBAGENT_ACTION_BRANCH_CREATE,
        SUBAGENT_ACTION_BRANCH_MERGE,
        SUBAGENT_ACTION_BRANCH_DELETE,
        SUBAGENT_ACTION_BRANCH_LIST,
        SUBAGENT_ACTION_INTEGRATION_APPLY,
    }
)
#: 把本对话的一份子代理报告另存到项目 ``docs/subagent-reports/``，别的对话按普通文件读（宿主
#: ``/secure/subagent-report/save``，与报告卡片「存入项目」同一套逻辑）。
SUBAGENT_ACTION_SAVE_REPORT = "save_report"
#: 只查看、不派发也不改分支的动作。subagent_tool 整体不进 READONLY_TOOLS（见 mode_policy），
#: 需要按动作判断只读时（如 Skill 白名单之外的确认闸）用这一组。
SUBAGENT_READONLY_ACTIONS = frozenset({SUBAGENT_ACTION_LIST, SUBAGENT_ACTION_BRANCH_LIST})
#: 可写子代理的写入方式（方案 §2.4）：沙箱槽位里的分支（默认）或直接写主工作区。
SUBAGENT_WORKSPACE_SANDBOX = "sandbox"
SUBAGENT_WORKSPACE_DIRECT = "direct"
#: 集成分支在 ``branch`` 参数里的名字。
SUBAGENT_INTEGRATION_BRANCH = "integration"
#: 沙箱 run 没传 branch 时宿主自动建的分支：``task-<worker 摘要>``。
SUBAGENT_AUTO_BRANCH_PREFIX = "task-"
SUBAGENT_AUTO_BRANCH_DIGEST_CHARS = 8
#: 为任务派发时（传了 ``issue_id``）自动分支改叫 ``issue-<任务 id 前 N 位>-<worker 摘要>``，
#: 宿主合并 / 提交回报时按它认出任务（与 ``issues::constants::ISSUE_BRANCH_*`` 一致）。
ISSUE_BRANCH_PREFIX = "issue-"
ISSUE_BRANCH_ID_CHARS = 8
#: ``branch_merge`` 的合并方式（与宿主 ``integration::STRATEGY_*`` 一致）。
SUBAGENT_STRATEGY_MERGE = "merge"
SUBAGENT_STRATEGY_SQUASH = "squash"
#: 设置页可调的子代理并发上限范围（每轮派发与后台同时在跑共用）；上限是 ``SUBAGENT_MAX_PARALLEL_CALLS``。
SUBAGENT_CONCURRENCY_MIN = 1
#: 设置页「影子仓库排除规则」（非 git 项目）：条数与单条长度上限，与宿主 ``shadow_rules`` 一致。
SUBAGENT_SHADOW_RULES_MAX = 100
SUBAGENT_SHADOW_RULE_MAX_CHARS = 200

SUBAGENT_CAPABILITY_READONLY = "readonly"
SUBAGENT_CAPABILITY_OPERABLE = "operable"

#: 子代理执行期的截断与递归上限（单位：字符 / 图步数）。
SUBAGENT_NAMESPACE_DIGEST_CHARS = 12
SUBAGENT_MIN_RECURSION_LIMIT = 64
SUBAGENT_RECURSION_PER_ITERATION = 8
SUBAGENT_DEFAULT_RECURSION_LIMIT = 4096
SUBAGENT_INSTANCE_LAST_TASK_CHARS = 500
SUBAGENT_INSTANCE_SUMMARY_CHARS = 1200
SUBAGENT_DONE_ANSWER_CHARS = 800

#: 子代理实例、记忆、报告与分支只属于派发它的对话（换对话后都找不到，跨对话转移见
#: ``docs/mode/子代理跨对话转移方案.md``）。下面两条是给主 Agent 看的提示，避免误判原因。
SUBAGENT_INSTANCE_UNAVAILABLE_MESSAGE = (
    "子代理实例已不在：交付超过 2 小时被回收、记忆太大没能落库而应用重启过，或不支持续聊；"
    "也可能属于另一个对话——子代理实例、分支、报告只属于派发它的对话。"
    "换对话后请用新的 instance_id 重新派发，在 task 里写明旧对话 id、报告路径、分支名；同一对话里需要时重新派发"
)
#: 宿主 acquire 返回的实例里「这次新建」的标记字段（``subagent_state::INSTANCE_CREATED_FIELD``，值必须一致）。
SUBAGENT_INSTANCE_CREATED_FIELD = "created"
#: direct 实例在本对话里第一次用到（宿主新建、记忆为空）时，交付结果里带的提示字段与文案。
SUBAGENT_NEW_INSTANCE_NOTE_FIELD = "instance_note"
SUBAGENT_NEW_INSTANCE_NOTE = (
    "这是本对话里新建的实例 `{instance_id}`，记忆为空；如果你想续用别的对话里的同名实例，它不会被带过来。"
    "要接着别的对话的工作，在 task 里写明旧对话 id、报告路径、分支名"
)
