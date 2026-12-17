"""本地 CLI 登记（0.4.5 W4a）的 sidecar 侧：只读宿主 ``/secure/cli/index``，给 head 写 ``<cli_index>``。

登记表由宿主持有（``<user_root>/cli_tools.json``）；sidecar 不读写文件、不检测、不开新执行通道，
CLI 的调用仍走 terminal 工具与 Security Gateway 的授权档位。本包不 import langchain / langgraph。
"""
