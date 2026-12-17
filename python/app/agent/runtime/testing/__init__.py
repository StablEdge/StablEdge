"""差分夹具（对齐稿 §7.2），只在测试里用。

- ``scripted_dab``：``ScriptedDab`` 按脚本回放 DAB 流式响应（真实 proxy 模型，HTTP 层换 ``httpx.MockTransport``），
  顺带当 ``WireRecorder`` 记下每次请求的原始字节；
- ``recorders``：SSE 帧、最终 state 的记录与归一化；
- ``parity``：场景跑一遍，与批 1 用 langgraph 录的 ``testdata/parity/<场景>.json`` 逐项比较。

本包 ``__init__`` 不做 import。
"""
