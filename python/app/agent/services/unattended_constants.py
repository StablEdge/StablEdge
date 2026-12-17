"""无人值守权限档与按档放行的动作集合（单一来源；判定逻辑在 ``unattended_policy``）。

11-23 从 ``unattended_policy`` 拆出：知识库 / issue 按档放开后，档位常量与动作集合集中在这里，
判定模块只留纯判定。``unattended_policy`` 原样重新导出这些名字，既有引用方不用改。
"""

from __future__ import annotations

from app.knowledge.constants import KNOWLEDGE_ACTIONS
from app.knowledge.drive_constants import (
    DRIVE_CLOUD_WRITE_ACTIONS,
    DRIVE_LOCAL_WRITE_ACTIONS,
    DRIVE_READ_ACTIONS,
)
from app.tools.issue_constants import (
    ACTION_ASK,
    ACTION_NOTE,
    ACTION_REPORT_STATUS,
    ACTION_REVIEW,
    ACTION_SUBMIT,
    ISSUE_READ_ACTIONS,
)
from app.tools.issue_constants import (
    ACTION_CREATE as ISSUE_ACTION_CREATE,
)
from app.tools.issue_ext_decide_constants import ACTION_DECIDE_EXTERNAL
from app.tools.issue_inbox_constants import INBOX_CARD_ACTIONS

# ---- 权限档取值(单一来源;与前端 features/task 常量对齐) ----
UNATTENDED_PROFILE_READ_ONLY = "read-only"
UNATTENDED_PROFILE_WORKSPACE_WRITE = "workspace-write"
UNATTENDED_PROFILE_FULL = "full"

VALID_UNATTENDED_PROFILES: frozenset[str] = frozenset(
    {
        UNATTENDED_PROFILE_READ_ONLY,
        UNATTENDED_PROFILE_WORKSPACE_WRITE,
        UNATTENDED_PROFILE_FULL,
    }
)

# 知识库 / 云盘写入(update / rename / drive_mkdir / upload / replace / favorite)无人值守自动执行的档位。
# 11-23 用户定:可写工作区与完全档放开,只读档照旧拦;白名单不能把只读档提上来(同长期记忆)。
KNOWLEDGE_WRITE_UNATTENDED_PROFILES: frozenset[str] = frozenset(
    {UNATTENDED_PROFILE_WORKSPACE_WRITE, UNATTENDED_PROFILE_FULL}
)
# 工具面上登记过的知识库动作；之外的（删除之类）无人值守一律拒，删除始终要人确认。
KNOWLEDGE_UNATTENDED_KNOWN_ACTIONS: frozenset[str] = (
    frozenset(KNOWLEDGE_ACTIONS) | DRIVE_READ_ACTIONS | DRIVE_LOCAL_WRITE_ACTIONS | DRIVE_CLOUD_WRITE_ACTIONS
)

# issue 工具无人值守放行的档位与动作（11-23 用户定）：可写工作区 / 完全档能读、回写进度、提问、
# 提交完成、验收、新建（只进「待接受」）；只读档照旧拦。接受 / 拒收 / 通过 / 退回、派给同事放进门，
# 由工具本体回 ISSUE_ACTION_NEEDS_CONFIRMATION（这些要人点卡）；工具面上没有删除、改授权。
# decide_external（0.4.7 P6）同样放进门：是否无确认执行由宿主按本轮记录的权限档判（只读档宿主拒）。
ISSUE_UNATTENDED_PROFILES: frozenset[str] = frozenset({UNATTENDED_PROFILE_WORKSPACE_WRITE, UNATTENDED_PROFILE_FULL})
ISSUE_UNATTENDED_ACTIONS: frozenset[str] = (
    ISSUE_READ_ACTIONS
    | frozenset({ACTION_REPORT_STATUS, ACTION_NOTE, ACTION_ASK, ACTION_SUBMIT, ACTION_REVIEW, ISSUE_ACTION_CREATE})
    | INBOX_CARD_ACTIONS
    | frozenset({ACTION_DECIDE_EXTERNAL})
)
