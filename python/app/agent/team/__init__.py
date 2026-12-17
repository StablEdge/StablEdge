"""Agent Team 的 Sidecar 运行时：办公室对话里负责人当主 Agent，成员是它的持久子代理。

- 团队快照由宿主按对话绑定从 ``team.db`` 读出后随请求下发（``contracts``），前端改不了；
- 负责人的系统提示与工具面按快照收窄（``prompts`` / ``policy``）；
- 成员经 ``team_member`` 工具运行，每人在这条对话里有一份持久记忆（``member_tool``）。

与对话页的 ``subagent_tool``（研究员 / 操作员）互不相干：团队轮次看不到它，普通轮次看不到
``team_member``。
"""
