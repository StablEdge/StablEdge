"""对话页子代理（subagent_tool）的新增运行时：文档交付、报告写入等（``docs/mode/子代理状态与组合方案.md``）。

边界：本包**禁止导入** ``app.agent.team``（Agent Team 只能参考其逻辑，不能耦合），由
``scripts/check-structure.ts`` 的 ``subagent-runtime-team-import`` 规则强制。与 Team 共用的
``delegate_*`` / ``subagent_store`` 只做向后兼容扩展。
"""
