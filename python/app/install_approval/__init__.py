"""安装审批卡（kind=``ability_install``）：mcp_install 与 cli_install 共用的载荷构造与弹卡。

- :mod:`app.install_approval.constants`：kind、subject、source、载荷键名；
- :mod:`app.install_approval.payload`：载荷构造（纯 Python）；
- :mod:`app.install_approval.ask`：经 ``permission_manager`` 弹卡等用户选择。

W4b（cli_install）接入：preview 拿到宿主给的 ``{command, args, risk}`` 后用
``build_item(source=<winget|npm|pip>)`` + ``build_payload(SUBJECT_CLI, …)`` 组卡，再调
``ask_install_approval``；不要另写一套卡片。
"""
