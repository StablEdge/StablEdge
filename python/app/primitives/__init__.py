"""项目自有的基础类型层：消息、工具、模型外壳、运行配置（去 LangGraph 阶段3）。

业务代码只从这里 import；实现在 ``_native``，全仓不再 import ``langchain*`` / ``langsmith``。
黄金样本在 ``testdata/``，当初用 langchain_core 1.7 录制；删包后不再重录，改行为要同时改样本并说明理由。
"""
