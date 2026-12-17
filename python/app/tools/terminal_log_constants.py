"""终端日志目录：宿主把所有终端（含用户手开的）输出写到工作区下这个相对路径。

与 Rust 侧 `terminal/mod.rs` 的日志落点、`scope_hint.TERMINAL_LOG_DIR_COMPONENTS` 保持一致。
"""

TERMINAL_LOG_RELATIVE_DIR = ".stabledge/.cache/terminal_log/"
#: text_file 检索时用的目录写法（不带末尾斜杠）。
TERMINAL_LOG_SEARCH_DIR = ".stabledge/.cache/terminal_log"
#: 用户关闭「Agent 读终端日志」后，读用户终端日志返回的错误码。
TERMINAL_LOG_HIDDEN_CODE = "TERMINAL_LOG_HIDDEN"
