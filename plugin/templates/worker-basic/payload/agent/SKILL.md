---
name: plugin.{{plugin_id}}
description: 读取 {{plugin_name}} 的上下文，并通过受控 Worker 执行声明的操作。
allowed-tools:
  - plugin_workspace
  - plugin_worker
---

# {{plugin_name}}

先读取当前 Workspace context。需要后台计算时，只调用 Manifest 声明的 Worker 与方法；
工具返回失败时不得报告成功，写操作后必须重新读取 context 验证状态。
