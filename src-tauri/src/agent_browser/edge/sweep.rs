//! 启动时孤儿清扫：**已停用**，本模块只保留停用原因，不含任何逻辑。
//!
//! 旧实现靠 profile 根目录下各实例写出的 `DevToolsActivePort` 文件找到上一轮残留、还在
//! 监听调试端口的 Edge，再连上去发 `Browser.close`。CDP 改走 `--remote-debugging-pipe`
//! 之后 Edge 不再开任何 TCP 调试端口、也不写端口文件，这条路既走不通，也不再需要：
//!
//! 1. **Job Object（kill-on-close）**：每个 Edge 在 `CREATE_SUSPENDED` 状态下就被放进
//!    [`crate::process::windows_job::KillOnDropJob`]，宿主进程不论正常退出还是被强杀，
//!    内核关闭 Job 句柄时都会结束整棵 Edge 进程树；
//! 2. **管道断开即退出**：管道两端的宿主侧句柄只在本进程里，宿主一死内核就关掉它们，
//!    Chromium 读到 EOF 后调用 `CloseBrowserSoon` 自行关闭浏览器
//!    （`chrome/browser/devtools/remote_debugging_server.cc`）。
//!
//! 两条机制彼此独立，任一生效即可回收；不再需要启动时扫描。
