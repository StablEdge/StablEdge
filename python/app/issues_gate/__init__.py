"""受任务约束会话的间接执行守门（sidecar 侧）。

判定全在宿主 ``/secure/issue/exec-gate``（``src-tauri/src/issues/indirect_gate.rs``），这里只负责
认出哪些工具调用属于间接执行、去问宿主、按结果在工具列表层隐藏或在调用层拒绝。
"""
