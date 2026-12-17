# SandboxExecutor 威胁模型

## 保证

- OS 后端强制限制文件、网络和进程树；Host 负责 identity、canonical path、目录 hash、
  runtime、策略和调用生命周期。
- Skill/runtime 根只读，workspace/调用级 temp 可写，其他路径默认拒绝。
- 可写根不得等于或落在受保护目录（应用数据根 + 以应用标识命名的目录 + 插件数据根 + 安装
  目录）里（落在里面只放行 Host 注入的豁免子树），由 `SandboxPolicy::validate` 在任何平台
  后端之前统一拒绝（`SANDBOX_WORKSPACE_PROTECTED`，见 `protected.rs`）。可写根包住受保护
  目录（项目绑在用户主目录）时照常执行，但后端必须把它遮挡在可写范围外，否则可写 ACE 会
  连带覆盖 StablEdge 的应用数据、登录态与安装目录；还不会遮挡的后端（macOS）仍按上面拒绝。
- Skill 脚本每次调用都接本次 Host CONNECT 代理：代理不核对域名、地址段和端口，脚本可访问
  任意 https 网站（包括内网、任意端口）；代理只检查两项：CONNECT 方法 + 本次 Basic 令牌，
  目标由 Host 按系统 DNS 解析后依次连接。Windows OS 层放行脚本主动连
  本机 loopback（127.0.0.1 / ::1）任意 TCP 端口，即「本机服务」直接连；直连公网、直接 DNS
  仍被拦。风险：本机上不需要口令的服务（例如代理软件、Redis、Docker）脚本也能连上。
- 只放行出站：WFP 规则只装在 `ALE_AUTH_CONNECT_V4/V6`，`ALE_AUTH_LISTEN` /
  `ALE_AUTH_RECV_ACCEPT` 不加 permit。脚本即使 bind 了回环端口，入站连接仍被 AppContainer
  网络隔离挡住（只授 `InternetClient`，不授 `internetClientServer` /
  `privateNetworkClientServer`），宿主连不上它，无法借抢占「预留后再绑定」的端口骗取
  Bearer 令牌；但 bind 本身仍可能让宿主的子进程绑定失败（DoS，非本层引入）。
- 代理环境变量只在 `skill_script/runtime.rs::attach_network` 一处注入：`HTTP_PROXY` /
  `HTTPS_PROXY`（带本次令牌）、`NO_PROXY=localhost,127.0.0.1,::1`、`NODE_USE_ENV_PROXY=1`。
- Skill 的 `network_hosts` 声明不再限制联网目标，只决定「拿不到 WFP lease」时报错还是断网跑
  （见下文 Windows 降级）。
- 代理不拆 https：证书由脚本自己的客户端校验，Host 不对网站证书做任何保证。
- 任何平台能力缺失、策略安装失败或清理状态不明均 fail closed。

## Windows

0.4.5 起每个工作区一个固定 AppContainer 身份（见下文「固定身份与持久授权」）、NTFS ACL 和
kill-on-close Job Object。工作区上的读写 ACE 是持久的（只铺一次）；Skill 快照与 runtime 的只读 /
可执行 ACE、程序、额外可写根和 temp 的 ACE 每次运行临时加，按（SID，路径）引用计数，最后一个运行
结束时撤（`windows_run_grants.rs`）。一次运行的顺序见 `windows.rs` 模块说明：断开 P → 确保持久授权 →
临时授权 → 加入联网租约 → 启动前核验 → 起进程 → 撤网络 → 撤临时授权 → 恢复 P。同步 ACL 操作全在
`spawn_blocking` 或自己的 `std::thread` 里，不占 tokio worker。

可写根包住受保护目录 P 时（`windows_acl_deny.rs`），**先断开 P，再授权**，结束时最后恢复 P。

**拒绝 ACE 对 AppContainer 无效（0.4.5 前本机实测）**：在文件上给指名包 SID 先拒
`FILE_READ_DATA` 再允许读，显式、继承两种写法、有无 `OWNER RIGHTS` 都试过，真实
AppContainer 进程照样读得到。所以遮挡不靠「给本次 SID 加拒绝」，旧的拒绝 ACE 方案已删。

现行机制是断开 P 的继承（`windows_acl_detach.rs`，恢复的快路径 / 整树判定在 `windows_acl_detach_restore.rs`）：读出 P 的整份 DACL，显式 ACE 原样保留，
继承来的 ACE 去掉 `INHERITED_ACE` 位后复制成显式（继承标志、掩码、SID 逐字节不变，子树照旧
从它们继承），只丢掉「允许型、SID 颁发机构为 15」（AppContainer / 能力 SID）的继承 ACE，
置 `SE_DACL_PROTECTED` 整份写回。于是本次 SID 在 P 及子树上没有任何允许；用户、SYSTEM、
管理员的权限一条不少，主程序、sidecar、WebView2（以用户身份运行）照常读写。之后应用数据类
P 本身只放行读属性 + 遍历（不继承），安装目录类 P 及子树授读 + 执行（只拒写）。落在 P 里的
运行根（快照、runtime、temp、同为可写根的豁免子树）有自己的显式允许，照常可用；P 与运行根
之间的各级只放行读属性 + 遍历。所有授权掩码都不含 `DELETE` / `FILE_DELETE_CHILD`
（`windows_acl.rs` 编译期断言），脚本本来就改不了名、删不掉 P 及其上级，不再需要锁链。

结束时 guard 先按 SID 逐条删自己加的允许，再按引用计数（同一 P 被几次并发运行共用）由最后
一个恢复：删掉复制件、去掉保护位整份写回，父目录的可继承 ACE 重新流进来，DACL 与断开前逐项
一致。P 本来就是断开继承的（用户自设）则不动、不留记录。断开前在数据根 `sandbox-detach/` 下
写残留标记（`windows_detach_journal.rs`，只有路径和复制件字节），恢复成功才删；恢复失败返回
`SANDBOX_ACL_RESTORE_FAILED`、记脱敏日志并留标记；进程被强杀或恢复失败时，下次启动由
`spawn_detach_recovery` 后台恢复，下次运行遇到时直接接管。标记只在「P 仍是保护态且复制件一条
不缺」时才用，对不上就只删标记、不碰 DACL。任何一步失败 fail closed。

### 固定身份与持久授权（0.4.5）

**为什么固定**：项目常常绑在用户主目录上（本机实测约 194 万个对象）。旧方案每次运行新建随机 profile、
给整棵树铺读写 ACE、用完再撤，一次就是几分钟，还会被网关超时挤掉。现在 profile 名为
`stabledge.skill-script.<规范化小写路径 SHA-256 前 32 位>`（与 wfp-helper `valid_profile_name` 同格式），
SID 由名字派生（`DeriveAppContainerSidFromAppContainerName`），同一工作区永远是同一个 SID，
持久授权只铺一次（`windows_identity.rs`）。规范化先 `canonicalize`（解开联接与 8.3 短名）。

**铺什么**：工作区根上一条本 SID 的显式允许，掩码 `DIRECTORY_READ_WRITE` = `0x1201BF`
（`icacls` 显示 `(OI)(CI)(RX,W)`，不含 `DELETE` / `FILE_DELETE_CHILD`）；子树里每个对象一条与系统自动
继承一致的继承副本（`(I)(RX,W)`）。逐对象用 `SetFileSecurityW` 只改本层（`windows_grant_walk.rs`），遇到
受保护的后代（用户自己断开继承的、正被遮挡的 P）不改也不下钻，不跟联接与符号链接。

**`TreeSetNamedSecurityInfoW` 方案已推翻（本机实测）**：它会把子树里所有受保护目录（含用户自己断开
继承的）的保护位一并去掉，等于替用户重新打开继承；`SetNamedSecurityInfoW` 每次又会把整棵子树重算一遍。

**登记**：数据根 `sandbox-grants/<工作区哈希>.json`（路径、文件身份 = 卷序列号 + 文件号、profile 名、
SID、掩码、`Pending` / `Complete`，`windows_grant_store.rs`）。第一次写 ACE 之前以 `Pending` 落盘，铺完改
`Complete`；只有 `Complete` 且 SID、掩码、文件身份都对得上才跳过遍历。同一路径换成了另一个目录（文件身份
不同）时，先按旧身份找回原目录撤掉再重铺。

**首次铺授权**（`windows_grant_job.rs`）：每工作区至多一个任务，跑在自己的 `std::thread` 上，不占 tokio
worker；全局任务表只在登记 / 摘除时短暂持锁，遍历期间不持任何全局锁（每个对象的 ACL 锁只在改写那一下
持有），主窗口和其他对话不受影响。一次运行最多等 `SKILL_SCRIPT_SANDBOX_PREPARE_WAIT_SECONDS`（15 秒），
没铺完返回 `SKILL_SCRIPT_SANDBOX_PREPARING`（503，带 `progress`）；Sidecar 发状态帧
`@i18n:status.sandboxPreparing:<N>` 并重试同一调用（`python/app/tools/skill_script_prepare_wait.py`），
累计不超过 `SKILL_SCRIPT_SANDBOX_PREPARE_MAX_SECONDS`（1800 秒），重试接上同一个任务；登记是上次中断留下的
`Pending` 时改报 `SKILL_SCRIPT_SANDBOX_PREPARE_RESUMING`（同样 503、可重试、带进度），状态帧是
`@i18n:status.sandboxResuming:<N>`（「…还没准备好：上次准备中断了，正在接着准备」）；网关单次 HTTP 超时
也加上了这 15 秒，所以不会被超时挤掉。遍历期间任务自己持住工作区里的 P（断开、加一次引用），遍历
遇到 P 即停，P 的子树不会被铺上授权。

**取消选「续铺」而不是回滚**：取消复用现有停止链路——用户停止当前工具调用时 Sidecar 的协程被取消、
不再重试，任务没有等待者超过 30 秒（`ABANDON_GRACE`，长于两次重试的空档；任务表、等待者与放弃判定在 `windows_grant_job_state.rs`）就自行停下；移除工作区时
直接 `cancel_and_wait`。停下后登记保持 `Pending`，下次真要在这个工作区跑脚本时才接着铺（已铺对象只读不写，幂等），启动时不铺。理由：
① 已铺的 ACE 只给这个固定 SID，没有进程以它运行时不给任何人任何权限，半铺状态没有安全后果；② 回滚要再
走一遍同样多的对象，取消反而更慢，用户下次还得重新等一遍；③ 卸载 / 移除工作区按登记整树撤，不依赖
铺完与否。`Pending` 期间脚本不会启动（运行必须等到 `Complete`）。

**预计耗时**：整个用户目录首次约几分钟，视主目录文件数而定（每对象一次读 DACL + 一次写，数字见下面「实测」）；续铺时已铺
对象只读不写；之后的运行只有登记查表 + 快路径，毫秒级。普通项目（几万对象）秒级。

**实测**：用 `#[ignore]` 探针 `windows_grant_timing_probe`（`windows_grant_timing_tests.rs`）测。先在 `%TEMP%` 下造一棵与
用户主目录同等规模的树，再执行 `$env:STABLEDGE_GRANT_PROBE_ROOT="<%TEMP% 下的树>"; cargo test --lib windows_grant_timing_probe -- --ignored --nocapture`。
根目录没设或不在 `%TEMP%` 下时直接 panic；登记放临时数据根，不注册 profile，用完按登记撤干净并全量核对。
输出首次铺授权、取消停下、续铺、整树撤销各段的耗时与对象速率，以及心跳最大间隔。

本机一次实测（11-21）。测试树共 194 万个对象：21 万个目录、173 万个空文件，没有受保护目录。

| 阶段 | 结果 |
|---|---|
| 首次铺授权 | 317.0 秒，6119 个/秒；`ensure` 调用 21 次，单次最长 15.2 秒 |
| 取消 | 铺到 970,496 个对象时发出；1 ms 后任务停下；`cancel_and_wait` 200 ms 后返回（它每 `POLL_INTERVAL` 200 ms 查一次结果） |
| 续铺 | 223.5 秒，8680 个/秒（已铺对象只读不写）；`ensure` 调用 15 次 |
| 整树撤销 | 335.9 秒 |
| 全量核对 | 残留 0 |
| 心跳最大间隔 | 调用方运行时 119 ms，独立线程 105 ms |

**`ensure` 单次为什么会超过 15 秒（实测 15.2 秒）**：按 `windows_grant_job.rs` 的 `ensure`，有三个来源。

1. 截止时刻 `deadline = Instant::now() + wait` 在 `attach`（`spawn_blocking`）返回之后才定。`attach` 的耗时不计入等待：任务已在跑时只查一次任务表；首次调用还要读登记、取文件身份、起线程，都是毫秒级。探针的计时从调 `ensure` 之前算起，所以把它也算进去了。
2. 循环每醒一次才查一次截止，间隔是 `POLL_INTERVAL` 200 ms。最后一次 `sleep` 可能在截止前一刻开始，所以最多晚 200 ms 返回。
3. tokio 定时器和调度有延迟：Windows 默认计时精度约 15.6 ms；调用方运行时的心跳最大间隔是 119 ms，说明运行时没有被长时间占住。

所以上界约为 15 s + 0.2 s + 几十毫秒，实测 15.2 秒在界内。对超时的影响：

- Sidecar 调网关的 HTTP 超时是 `SKILL_SCRIPT_GATEWAY_TIMEOUT_SECONDS` = 300 + 30 + 15 = 345 秒（`python/app/skills/constants.py`）。
- 返回 `PREPARING` / `PREPARE_RESUMING` 的那次调用：脚本没启动，只花了快照准备（截止 25 秒）加 `ensure`（约 15.2 秒），约 40 秒，远低于 345 秒。
- 在等待期内铺完、接着跑脚本的那次调用：最坏是 25 + 15.2 + 300 = 340.2 秒。多出的 0.2 秒占用的是快照预算里留给归还快照和 HTTP 往返的 5 秒余量（`SNAPSHOT_FINISH_RESERVE_SECS`），还剩约 4.8 秒。
- Sidecar 的累计重试上限 1800 秒按墙钟算，每次多 0.2 秒，21 次约 4 秒，影响可以忽略。

**还要在实机上再测一次**：真实主目录里有受保护目录（应用数据、安装目录等），遍历时会跳过或拒绝，耗时和这次的测试树不一样。用户重启后在实机首次铺授权时，按同样的口径再记一次真实数字。

**两次运行之间为什么安全**：ACE 只对以这个 SID 运行的进程生效。只有宿主在运行脚本时才以它起进程，
起之前一定已断开 P 并核验通过。同一用户的其他程序虽然能自己建同名 profile、以这个 SID 起进程，但它本来就以
用户身份拥有工作区和应用数据的全部权限，得不到更多（不是提权）；其他 AppContainer 应用的 SID 不同，没有
授权给 ALL APPLICATION PACKAGES。两次运行之间 P 已恢复继承，P 本身可能重新带上本 SID 的继承允许，但只有
本 SID 的进程用得上，而下一次运行起进程前一定会再断开 P、再核验。

**快路径只改 P 一层**：断开 / 恢复 P 只写 P 自己的 DACL（`SetFileSecurityW`），不让系统重算 P 的子树。
P 的子项上物理存着的继承 ACE 不动：铺持久授权时 P 已断开、遍历不进 P，所以它们本来就没有本 SID。
顺序必须是「先断开 P → 再授权 → 最后恢复」：先授权的话，可继承 ACE 会先流进 P 的子树，只改 P 一层
就挡不住了。

**启动前核验**（`windows_mask_verify.rs`）：每次起进程前查应用数据类 P 和它的直接子项（运行根除外）：
进程令牌里的 SID（本 SID、`S-1-15-2-1`、`S-1-15-2-2`、能力 SID，联网时加 internetClient）有超出通道权限的
显式允许 → 直接 `SKILL_SCRIPT_SANDBOX_MASK_INCOMPLETE`（500，不可重试，脚本不启动），不替用户改显式 ACE；
继承来的越权允许 → 在 P 的子树里 strip 掉再复查，清不掉也拒绝。strip 只删 AppContainer / 能力 SID 的允许，
只会让 P 子树更严，用户、SYSTEM、管理员和应用自身不受影响。断开 P 时 `detached_aces` 已丢掉继承来的
AppContainer 允许，所以它们不会被误判成显式越权。只查直接子项是成本取舍：更深的越权继承 ACE 只可能
来自整树重算，而整树重算会先在 P 自己或直接子项上露出来。

**并发**：同一工作区的并发运行共用 SID。只读根、可执行根、临时根按（SID，路径）计数，遮挡 ACE 按
（SID，路径，掩码，是否可继承）计数，最后一个持有者走时才撤；WFP 租约按 SID 共享
（`windows_network_share.rs`），一个联网、一个断网时后来者返回 `SKILL_SCRIPT_SANDBOX_NETWORK_BUSY`（409，可重试），
因为租约存续期间断网运行也能连上回环。

**三处清理**（`windows_grant_cleanup.rs`，撤干净才删 profile 与登记，撤不干净留登记下次再试）：

- 移除工作区：`workspace_delete` → `spawn_workspace_grant_revoke`（后台线程，正在铺的先 `cancel_and_wait`）。
- 启动清孤儿：`spawn_detach_recovery` 里先恢复残留的断开继承，再 `cleanup_orphans`：登记的目录不在原路径
  时按文件身份（`OpenFileById`，移动、改名不变）在原卷上找回新位置撤掉。
- 卸载：NSIS `PREUNINSTALL` 里结束进程之后、删凭据之前执行 `<主程序> --cleanup-sandbox-grants`（覆盖升级不执行，
  与是否勾选删除数据无关，最多等 15 分钟），数据根取 `DataRoot::system()`。

### 最坏情况：半铺状态（`Pending`）

**半铺是什么**：登记是 `Pending`；工作区根上已有本 SID 的 `(OI)(CI)(RX,W)` 显式允许（遍历第一个处理根）；
遍历走过的后代各有一条 `(I)(RX,W)` 继承副本；没走到的对象没有本 SID 的 ACE。半铺期间在已走过的目录里新建的
对象由系统自动继承 `(I)(RX,W)`（与铺完一致），在没走到的目录里新建的没有。被遮挡的 P 和用户断开继承的目录
连同子树都没有（遍历不进）。掩码始终是 `0x1201BF`，不含 `DELETE` / `FILE_DELETE_CHILD`。

**谁能用**：只有以本 SID 运行的进程。宿主只在登记 `Complete` 之后才以它起进程；`Pending` 期间的运行一律返回
`SKILL_SCRIPT_SANDBOX_PREPARING` / `_PREPARE_RESUMING`，脚本不启动（不静默失败：模型拿到带「上次中断了、正在接着准备、
脚本没跑、稍后重试」的码和提示，用户看到同义的状态条）。所以半铺期间实际没有进程用得上这些 ACE。同一用户的
其他程序能伪造该 SID，但得不到超出用户本身的权限（见「两次运行之间为什么安全」）。

**怎么清**：与铺完的完全一样，四处清理都按登记整树撤、不看状态（撤模式连受保护的后代也下钻），正在铺的先
`cancel_and_wait`：移除工作区、同卷改名或移动后的下次启动、卸载、`--cleanup-sandbox-grants`（用例
`windows_grant_cleanup_tests.rs` 的 `removing_a_pending_workspace_revokes_the_half_granted_part`、
`pending_workspace_renamed_or_moved_on_the_same_volume_is_revoked_at_startup`、`uninstall_revokes_pending_records`、
`cleanup_sandbox_grants_entry_revokes_pending_records`）。手动清同下节 `icacls` 模板。

**下次怎么接着铺**：只在下次真要在这个工作区跑脚本时（`windows_grant_job::ensure` 只由运行路径调用；启动时的
`spawn_detach_recovery` 只恢复断开的继承、清不在原位的登记，原位的 `Pending` 不动，用例
`startup_does_not_resume_a_pending_grant`）。任务从根重新遍历：已有正确 ACE 的对象只读 DACL 不写，缺的补上；
等待超过 15 秒返回 `SKILL_SCRIPT_SANDBOX_PREPARE_RESUMING`，状态条显示续铺进度，同样可以停止；铺完改 `Complete`，
脚本才启动。续铺时 194 万对象仍要逐个读一遍 DACL，比首次快（写的少），但不是瞬时的。

三种中断各留下什么：

| 中断 | 工作区上的 ACE | 登记 | 被遮挡的 P | 下次怎么办 |
| --- | --- | --- | --- | --- |
| 取消（用户停止后 30 秒没有等待者、移除工作区 / 卸载时 `cancel_and_wait`） | 半铺；当前对象要么没动要么已写完（每个对象处理前检查一次停止标志） | `Pending` | 任务退出前释放，走快路径恢复继承、删掉 `sandbox-detach/` 标记 | 下次运行续铺；移除 / 卸载整树撤 |
| 宿主崩溃 / 被强杀 | 半铺；单个对象的 `SetFileSecurityW` 是整体替换，不会留下半条 DACL | `Pending`（第一条 ACE 之前已落盘；写临时文件再改名，不会半份） | 保持断开，标记在 `sandbox-detach/`；下次启动 `recover_on_startup` 恢复，或下次运行接管 | 同上 |
| 断电 | 同崩溃；最后几个对象的写入可能没落盘（等于没铺到，续铺补上） | `Pending`：登记先 `sync_all` 再改名、再写 ACE；NTFS 元数据日志按顺序提交，不应出现「ACE 在、登记没了」 | 同崩溃 | 同上；万一登记丢了而 ACE 在：在同一路径再跑一次脚本会得到同一 SID、重建登记；否则按 `icacls` 手动清 |

三种情况下都不会出现「脚本在半铺的工作区里跑起来」：起进程的前提是登记 `Complete`。铺授权任务自己不起脚本，
不动运行根（Skill 快照、runtime、temp），所以铺授权中途中断不会在运行根上留下任何东西。

### 残留面与手动清理

本 SID 形如 `S-1-15-2-<7 段十进制数>`（不是 `S-1-15-2-1` / `S-1-15-2-2`，那两个是系统的）。没有进程以它运行时，
下表里的残留 ACE 不给任何人任何权限，影响只是 DACL 里多一条无主条目（属性页里显示为未知 SID）。

| 场景 | 留下什么 | 下次启动能否自动清 |
| --- | --- | --- |
| 同卷内把工作区移走 / 改名 | 新位置根上 `(OI)(CI)(RX,W)` 显式允许，子树 `(I)(RX,W)` | 能：按文件身份找回新位置整树撤，再删 profile 与登记 |
| 跨卷移动（复制 + 删除）或复制一份 | Explorer 复制不带 ACL，副本干净；`robocopy /SEC` 等保留 ACL 的工具会把根上的显式允许带到副本 | 不能：原卷上找不到→只删登记；副本只能手动清 |
| 工作区目录被删 | 无（ACE 随对象删掉） | 删登记与 profile |
| 不走卸载程序、只删安装目录 | 工作区上的 ACE，登记还在数据根 | 重装后照常复用；不重装就手动清 |
| 不走卸载程序、连 `%APPDATA%\StablEdge` 一起删 | 工作区上的 ACE，登记没了；AppContainer profile（注册表 `HKCU\Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppContainer\Mappings\<SID>` 与 `%LOCALAPPDATA%\Packages\<profile 名>`） | 不能；重装后在同一路径再跑一次脚本会得到同一 SID、重建登记，之后移除工作区或卸载即可清掉；否则手动清 |
| 宿主崩溃 / 被强杀（运行中） | 运行根（Skill 快照、runtime、程序、temp）上本 SID 的读 / 执行授权；P 的断开状态 | P：启动时按 `sandbox-detach/` 恢复；运行根：下次运行授权时并入、结束时撤 |
| 卸载超过 15 分钟被杀 | 半撤状态，登记保留 | 不勾删除数据：重装后按登记可再清；勾了：登记随数据根删掉，只能手动清 |
| 以另一个管理员身份运行卸载程序 | `%APPDATA%` 是那个账户的，找不到登记，什么都没撤 | 不能；手动清 |

手动清理模板（不需要管理员，工作区是自己的文件）：

```bat
REM 1. 找形如 S-1-15-2-…:(OI)(CI)(RX,W) 的显式条目（不带 (I) 的那条）
icacls "<工作区>"
REM 2. 整树删掉该 SID 的全部允许（本机探针已验证子项上的继承副本一并清掉）
icacls "<工作区>" /remove:g *<SID> /T /C
```

不确定哪个 SID 是 StablEdge 的，用原工作区路径（登记时的路径，不是移动后的）算出来（PowerShell，本机已验证）：

```powershell
$key = 'C:\Users\Me\Projects\Demo'.TrimEnd('\').ToLowerInvariant()   # 原工作区路径
$hex = -join ([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($key)) | ForEach-Object { $_.ToString('x2') })
$name = 'stabledge.skill-script.' + $hex.Substring(0, 32)
Add-Type -Namespace StablEdge -Name AppContainer -MemberDefinition @'
[DllImport("userenv.dll", CharSet = CharSet.Unicode)] public static extern int DeriveAppContainerSidFromAppContainerName(string name, out IntPtr sid);
[DllImport("userenv.dll", CharSet = CharSet.Unicode)] public static extern int DeleteAppContainerProfile(string name);
[DllImport("advapi32.dll", CharSet = CharSet.Unicode)] public static extern bool ConvertSidToStringSid(IntPtr sid, out string text);
'@
$ptr = [IntPtr]::Zero; [void][StablEdge.AppContainer]::DeriveAppContainerSidFromAppContainerName($name, [ref]$ptr)
$sid = $null; [void][StablEdge.AppContainer]::ConvertSidToStringSid($ptr, [ref]$sid); $sid
# 可选：删掉无主 profile
# [StablEdge.AppContainer]::DeleteAppContainerProfile($name)
```

其他残余风险：

- 同卷内从别处**移入**工作区的文件保留原 ACL（移动不重算继承），没有本 SID 的继承副本，脚本读写不了它们
  （少授方向）；反过来从工作区**移出**的文件带着 `(I)(RX,W)` 副本，脚本运行期间如果知道它的路径还能
  读写它（不含删除）。要收紧就对该文件套上面的 `icacls /remove:g`。
- 移除工作区时，同一路径上正在跑的脚本会在运行中失去工作区授权。
- 运行中崩溃后、下一次运行之前，运行根上留着固定 SID 的读授权（旧方案是不可复用的随机 SID）；只对本
  SID 生效，并且本来就是下一次运行会授的权限。

### S 章：卸载钩子真机验证（用户虚拟机）

本地只做了静态检查（`node --test scripts/check-uninstall-purge.test.mjs`、`npm run check:uninstall-purge`）和 Rust 单测，
NSIS 卸载链路在干净 Win11 / Win10 虚拟机上用签名正式包验证。

准备：装 0.4.5 正式包；建本地项目 A（普通目录，含几层子目录，另建一个用 `icacls A\locked /inheritance:d` 断开
继承的子目录）和 B（用户主目录）；各跑一次带脚本的 Skill。确认 `%APPDATA%\StablEdge\sandbox-grants\` 有 2 份
`.json`，`icacls A`、`icacls B` 各有一条 `S-1-15-2-…:(OI)(CI)(RX,W)`，记下两个 SID；记下 `icacls A\locked` 与
`icacls "%APPDATA%\StablEdge"` 的输出。

| 用例 | 操作 | 判过标准 |
| --- | --- | --- |
| S-1 | 主动卸载，不勾「删除应用数据」 | 详细信息里有 `sandbox grants: revoked 2, failed 0`，没有 `did not finish`；两个 SID 各自 `icacls <项目> /T /C \| findstr <SID>` 0 行；`sandbox-grants\` 为空、数据根其余内容保留；注册表 `AppContainer\Mappings\<SID>` 不存在；`A\locked` 与 `%APPDATA%\StablEdge` 的 `icacls` 输出与准备时一致 |
| S-2 | 主动卸载，勾「删除应用数据」 | 同 S-1 的 ACE 与注册表判据；数据根整棵删除（证明撤授权在删数据根之前） |
| S-3 | 覆盖升级（应用内更新或新包 `/UPDATE`） | 详细信息为 `update mode, sandbox grants kept`；ACE 与登记都在；升级后再跑脚本不出现「正在准备沙盒权限」 |
| S-4 | 静默卸载 `/S` | 同 S-1 |
| S-5 | 长耗时脚本运行中卸载 | 进程先被结束、再清理；ACE 撤干净；`sandbox-detach\` 为空，应用数据目录继承已恢复（S-2 下不适用） |
| S-6 | B 首次铺授权进行中（状态条显示进度）卸载 | 清理先取消任务再撤；`failed 0`；B 上无该 SID |

全部用例：卸载不弹窗、不失败；A 的清理秒级，B 不超过首次铺授权耗时。任一项不过即不判过，并把详细信息与
`icacls` 输出一起反馈。

联网调用先向独立 WFP Helper 申请动态 lease。Helper 在自有动态 provider/sublayer 的
`ALE_AUTH_CONNECT_V4/V6` 层按 AppContainer SID 安装“TCP loopback（任意端口）permit +
其余连接 block”，再以全局互斥保护 loopback exemption 的读改写（同一工作区的并发联网运行共用一份 lease，
最后一个离开才释放）。Host 只有收到
`ready` 后才授予 `InternetClient` 并启动脚本；管道断开会释放 exemption，动态 WFP 会话
由 BFE 自动回收。

debug 构建可在显式 `STABLEDGE_WFP_DEV_HELPER=1` 下使用一次性 UAC 前台 Helper；release
只使用按需 Windows Service。Service 首次启用/修复/移除需要 UAC，健康态不重复提权，
空闲后退出。Helper、调用 PID、瞬态 profile 名/SID 派生关系和代理端口任一校验失败，
或 BFE/WFP/loopback 清理状态不明，均返回 `SANDBOX_UNAVAILABLE`，不得回退到仅
`HTTP_PROXY`；协议版本不符单独返回 `SANDBOX_NETWORK_HELPER_OUTDATED`（见下文）。

### 助手未就绪时的降级（`windows_network.rs`）

只有「助手没就绪」三种情况可以降级：正式包服务未安装（`SANDBOX_NETWORK_SETUP_REQUIRED`）、
助手版本过旧（`SANDBOX_NETWORK_HELPER_OUTDATED`）、调试构建没开前台助手。

- 未声明 `network_hosts` 的脚本：不授 `InternetClient`，断网继续跑（与改动前不联网脚本的
  行为一致），记 warn，并在 stderr 最前面加一行 `[stabledge] SANDBOX_NETWORK_OFFLINE: <短码>`，
  短码为 `WFP_HELPER_NOT_INSTALLED` / `WFP_HELPER_NEEDS_REPAIR` / `WFP_DEV_HELPER_DISABLED`。
- 声明了的脚本：照旧报 `SKILL_SCRIPT_SANDBOX_NETWORK_SETUP_REQUIRED`，版本过旧时报
  `SKILL_SCRIPT_SANDBOX_NETWORK_HELPER_OUTDATED`（引导到设置里修复）。
- 其余 WFP 错误（管道连不上、服务进程校验失败、过滤安装失败等）一律 fail closed。

### 协议 v2 与升级路径

`stabledge_wfp_helper::PROTOCOL_VERSION` = 2。v2 助手对版本不符的请求回显式
`UNSUPPORTED_PROTOCOL` 错误帧（v1 是不回帧直接断开）。宿主拿不到帧时用 v1 的 `Health`
再问一次（`windows_wfp/probe.rs::legacy_probe`）：v1 回 `Healthy` 即判定「助手过旧」，设置页
显示「助手版本过旧，需要修复」（`sandbox_network_status.outdated`）。

- NSIS 默认按当前用户安装、不提权。安装前钩子会跑 `--uninstall-service`，但非提权删不掉
  服务（服务 SDDL 给普通用户的只有查询/启动类权限），返回值也被忽略；服务保留，路径仍指向
  `$INSTDIR\stabledge-wfp-helper.exe`。服务按需启动、空闲 30 秒自退，二进制通常会被新版覆盖，
  下次启动即为 v2。
- 若升级恰好落在服务运行窗口内（文件被锁，`taskkill` 杀不掉 SYSTEM 服务进程），老二进制可能
  留下：新宿主检测到「过旧」，由用户在设置里点「修复」（卸载 + 重装服务，需要 UAC）。未声明
  的脚本在此期间断网跑，不会崩。
- MSI 的自定义动作只在卸载时执行。

## macOS

使用参数化 deny-by-default Seatbelt profile 和 `/usr/bin/sandbox-exec`。profile 只开放
必要系统库、固定 runtime、Skill、workspace、temp 与当前代理端口；profile 通过 `-p`
内存参数传入，不生成可残留的 profile 文件。macOS 后端尚未放开本机服务，仍只放行代理端口
（在 macOS 分支跟进）。

`sandbox-exec` 已被 Apple 标记 deprecated。启动 smoke 失败时禁用 `run_script`，不得回退
裸进程；Apple 移除或实质改变该接口、签名/公证环境不再允许 profile、或行为矩阵出现无法
修复的偏差时，必须重新评审替代后端。

## 不保证

- 不判断脚本业务语义、正确性、幂等性或输出真实性。
- 不自动安装依赖，不提供长期网络凭据，不跟踪 workspace 产物。
- 不把 Skill 包内声明视为授权；`network_hosts` 也不再限制联网目标。
- 不保证脚本访问的网站证书有效：代理不拆 https，校验由脚本的客户端自己做。
- 自己解析代理变量的库（如 axios）可能不发 CONNECT，请求会被代理拒绝或被 OS 层拦下。
