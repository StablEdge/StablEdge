---
name: plugin.stabledge.workspace-example
description: 读取并操控 Workspace Example 测试工作区。
allowed-tools:
  - plugin_workspace
---

# Workspace Example

仅当系统提示确认本插件工作区已绑定当前对话时使用。

先调用 `plugin_workspace` 的 `get_context` 读取 `draft`。如需修改内容，只能通过
`invoke_action` 发送插件已实现的 action；不要指定其他插件实例。
