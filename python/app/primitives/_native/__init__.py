"""自研类型原语（去 LangGraph 阶段3 3-C）：消息、分片聚合、工具、工具 schema、模型外壳、config。

行为以 langchain_core 1.7 为准，由 ``app/primitives/testdata/`` 的黄金样本锁定；``app/primitives/*`` 的
公开名指向这里（3-D 起）。本包不 import ``langchain_core``，也不 import ``app.agent.*``。
"""
