# SandboxExecutor 威胁模型

## 保证

- OS 后端强制限制文件、网络和进程树；Host 负责 identity、canonical path、目录 hash、
  runtime、策略和调用生命周期。
- Skill/runtime 根只读，workspace/调用级 temp 可写，其他路径默认拒绝。
- 可写根不得等于或落在受保护目录（应用数据根 + 以应用标识命名的目录 + 插件数据根 + 安装
  目录）里（落在里面只放行 Host 注入的豁免子树），由 `SandboxPolicy::validate` 在任何平台
  后端之前统一拒绝（`SANDBOX_WORKSPACE_PROTECTED`，见 `protected.rs`）。可写根包住受保护
  目录（项目绑在用户主目录）时照常执行，但后端必须把它遮挡在可写范围外，否则可写 ACE 会
  连带覆盖 StablEdge 的应用数据、登录态与安装目录；还不会遮挡的后端（macOS）仍按上面拒绝，Linux
  怎么遮、哪一种还拒见下面 Linux 一节。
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

## Linux

经独立的沙箱启动器 `/usr/bin/stabledge-sandbox run` 执行（源码 `src-tauri/sandbox-launcher/`）：外层
bubblewrap 建新的用户、挂载、进程、网络、IPC 命名空间，只绑策略里的目录；内层在同一个二进制里依次设
`no_new_privs`、Landlock、seccomp、rlimit 后执行目标程序。宿主只负责把策略译成启动器参数
（`linux_args.rs`）、启动、限时、读结果（`linux.rs`）。

每次调用前先看启动器的 `probe` 结论（`linux_probe.rs`）。启动器不在、探测没过或超时时返回
`SANDBOX_UNAVAILABLE`，不得改成不经启动器执行。启动器报告自身
失败时本次调用按失败处理；它的 `SBX_*` 码只进日志，不作任何分支的依据（报错行和目标程序共用
stderr，可以伪造）。

Skill 脚本在 Linux 上每次调用都有网，请求带不带 `network_hosts` 都一样（用户 11-23 定，和 Windows 一致）。
调用方和别的平台走同一条路：`skill_script/runtime.rs` 的 `attach_network` 起本次专用的代理、注入代理变量、
策略给 `HttpsProxyAllowlist`；Linux 后端见到这种策略一律传 `--net host`，里面的字段（含 `on_lease_unavailable`）
都不看，`Deny` 仍传 `--net deny`（`linux_args.rs` 的 `net_value`，文件头「网络」一节）。以前「要联网的调用
在 Linux 上拒两次」的那两处（`skill_script/network.rs`、`linux_args.rs` 的 `check_supported`）和常量
`NETWORK_ALLOWLIST_SUPPORTED` 已经删掉，给模型的提示里单说联网的那几句也删了。代理在 Linux 上不是边界：认代理变量的
客户端经它出去，自己直接开套接字的不经过它，这台机器连得到的地方（含本机回环上的端口）都连得到——这是不隔离
网络的已知后果，不要在宿主里加判断去补。长驻 Worker（`linux_worker.rs`）不改，仍是 `--net deny`。

这样做的由来（用户 11-21 定）：Linux 上 Skill 脚本联网时不隔离网络，不做域名白名单。启动器这一半：
契约第 2 代的 `--net host`（不建网络命名空间，seccomp 多放行 IPv4、IPv6 两个协议族和「路由」这一种 netlink——
列网卡、解析域名要用，只能查不能改，用户 11-21 定；连出去 Landlock 不限制，连进来的不给，见下一段；文件、进程、
权限几层和 Landlock 的作用域照旧，其余协议族和 netlink 的其余协议照旧拒）。宿主这一半 11-23 接上
（`REQUIRED_LAUNCHER_PROTO` 接 `--mask` 时已经提到 2）。接的前提是本机那两个不要口令的端口先收掉：`--net host` 下脚本
连得到宿主回环上的每一个端口。两件都已经从 domode 合过来（11-23 读代码核的，没有从沙箱里去连着试）：辅助进程
每个请求都要带宿主给的全局口令，没给口令就不启动（`sidecar/auth.rs`、`python/app/api/auth_middleware.py`、
`python/app/main.py` 的 `require_configured_token`）；后台浏览器的调试口改走管道，不再开 TCP 端口
（`agent_browser/edge/process.rs`、`pipe.rs`）。以后宿主在本机回环上新开端口，必须带口令，否则脚本连得上。

`--net host` 下不给监听（11-23 加，启动器这一半）。光是「端口都带口令」不够：脚本和宿主在同一个网络命名空间里，
能监听就能把宿主的辅助进程刚放掉的回环端口接过去（辅助进程启动时先拿端口号、关掉、过几秒再占；崩了以后旧端口
也空着），宿主照旧带着口令往那个端口发请求，口令就到了脚本手里。两道：seccomp 把 `listen` 整个拒掉（各代内核
都有效）；Landlock 第 4 代起（内核 6.7）TCP 另外不能 `bind`。只靠后一道不行：不 `bind` 直接 `listen`，内核会自动
分一个临时端口，Landlock 管不到（11-23 在内核 6.8 上实测，同一个进程连开 600 个都成）。代价：联网的脚本起不了
任何监听，本机进程间用的 Unix socket 监听也在内（过滤器只看得到描述符号，分不出种类）；TCP 客户端也不能先
`bind` 再连。断网的调用不变。Windows 后端的口径相近：`policy.rs` 里 `HttpsProxyAllowlist` 的注释写的是回环
「只放出站，不放监听/接受」（读注释，Windows 上没实测）。这个代价用户 11-23 已定：禁，一律不许，Unix socket
一起禁。Skill 脚本每次都是 `--net host`，所以对脚本来说就是「不能监听」；监听被拒时脚本自己拿到权限错误退出，
宿主不知情，所以事先告诉模型：后端声明（`linux_args.rs` 的 `SCRIPTS_CANNOT_LISTEN`，经 `script_limits.rs`），
宿主启动辅助进程时用环境变量 `STABLEDGE_SKILL_SCRIPT_NO_LISTEN` 告诉它（`sidecar/launch_env.rs`），它在 `run_script`
的 `network_hosts` 参数说明后面多写一句（`python/app/tools/skill_script_listen.py`）；没声明的平台文字一个字不变。
辅助进程那边「端口不要关了再开、不往没确认身份的端口发
口令」是根上的修法，不在沙箱这块；那边修扎实以后这一条可以再放开。

已知并接受的口子（不是漏做）：内核低于 6.12（Landlock 第 6 代之前）时，带联网的脚本连得到本机上的抽象
Unix socket——`--net host` 下沙箱和宿主在同一个网络命名空间里，抽象 socket 归它管，文件系统那几层挡不到，
能挡的只有 Landlock 第 6 代起的作用域。用户 11-22 定：接受，写进告知，和「本机不要口令的端口脚本也连得上」
算同一类。所以启动器和宿主都不为它另加检查，以后也不要顺手加（内核低于 6.12 时不让联网的脚本新建 Unix
socket、或者干脆不给跑，是当时列出来而用户没选的两条；前一条会弄坏脚本里哪些用法没试过）。断网的调用不受
影响：有自己的网络命名空间，各代内核上都连不上。用户看得到的告知跟宿主接联网那一半一起写。首版只做 Wayland
会话；以后做 X11 会话时这件事要重新拿出来定（那时 X 服务器对同一本地用户放不放行会不一样）。各系统上的
实测、连上以后能做什么，见 docs/Linux沙箱已验证系统.md 的 3.5。

带联网的调用（Skill 脚本每次都是）另外从系统拿两样东西，接在 `linux.rs` 里：
根证书文件经 `SSL_CERT_FILE` 交给脚本（`linux_ca_bundle.rs`）；`/etc/resolv.conf` 指向的那一个文件只读交进沙箱
（`linux_resolv_conf.rs`——只交文件，不交它所在的目录，那个目录里有 systemd-resolved 的控制 socket）。
两样都是找不到就不给、调用照常执行、只记一行不带路径的日志。

启动器契约代数。启动器的 `probe` 报一行 `proto=<整数>`（启动器 `probe.rs` 的 `LAUNCHER_PROTO`），宿主里写着
至少要几（`linux_probe.rs` 的 `REQUIRED_LAUNCHER_PROTO`）。报告里的数低于要求（没有这一行按 0 算）就判
沙箱不可用，原因码 `PROBE_PROTO_TOO_OLD`，不拿这个启动器执行。缘由：启动器比宿主旧时，自检照样能过，
而宿主每次调用都带旧启动器不认的参数，每次调用都失败（11-21 在装出来的包上实际发生过：宿主带
`--shm-dir`，包里的启动器早于加这个参数的那一笔）。规矩：

- 启动器每加一个宿主会依赖的参数或语义，代数加一，下表加一行；宿主开始依赖它时把要求提到那一代。
- 启动器不删参数、不改已有参数的意思。所以启动器的代数比宿主认识的高时照常用：软件包升级之后、应用
  重启之前，是旧的宿主进程在调新启动器。
- 宿主和启动器在同一个包里一起出。应用内更新只能整包换，不能只换宿主。
- 代数只管「宿主传给启动器的参数和语义」。启动器传给 `bwrap` 的参数（比如 `--disable-userns`）不算：那是
  启动器自己按 `bwrap` 的版本判的（`bwrap_features.rs`），改它不加代数。
- 「不删参数」有测试钉着：启动器的 `run_args_contract_tests.rs` 把每一代的选项列成表，这一版必须全认。
  下表加一行时那张表也加。给已有选项加新取值（比如 `--net host`）列在同一个文件的取值表里。

| 代数 | 这一代加了什么 |
|---|---|
| 0（报告里没有 `proto`） | 只认 `--ro`、`--rx`、`--rw`、`--net deny`、`--rlimit-as`、`--rlimit-data`、`--rlimit-cpu`、`--rlimit-nproc`、`--cwd`、`--env-pass`。 |
| 1 | `run` 认 `--shm-dir`（把沙箱的 `/dev/shm` 换成宿主给的磁盘目录）；`probe` 报 `proto`；不认识的选项报 `SBX_ARG_UNKNOWN`，说明里只有选项名。 |
| 2 | `--net` 多认一个值 `host`（不隔离网络：可用 IPv4、IPv6 和「路由」netlink）。`--net` 给了不止一次、取值不一致时报 `SBX_ARGS_INVALID`（重复同一个值照旧接受）。`run` 认 `--mask <目录>`（可以给多个）：把落在某条 `--ro` / `--rx` / `--rw` 路径下面的一个目录遮住——沙箱里看它是空的、写不进，它和它的各级上级改不了名、删不掉；目录必须已经存在，从 `/` 到它每一级都是真目录（不是符号链接），否则报 `SBX_ARGS_INVALID`（规则和实测见启动器 `mask.rs`）。宿主从接上 `--mask` 起要求第 2 代（`--net host` 还没用到）。 |

认 `--shm-dir` 但还不报 `proto` 的启动器（只在开发过程中存在过，没进过任何软件包）按第 0 代算。
报 `proto=2` 但还不认 `--mask` 的启动器同样只在开发过程中存在过（11-22 当天的几笔提交之间），没进过
任何软件包，所以 `--mask` 并进第 2 代，不另开一代。第 2 代的启动器一旦进了软件包，再加东西就必须是第 3 代。

代数表和实际参数对不上时（宿主带了启动器不认的选项，而代数检查放行了），启动器以 125 退出并报
`SBX_ARG_UNKNOWN: <选项名>`；宿主把这次调用报成失败，选项名校验写法后记进日志字段 `unknown_option`，
不去掉选项重试。看到这条日志就该补上表里漏的那一代。

超时和宿主崩溃都靠 bubblewrap 的 `--die-with-parent` 带走沙箱里的进程：超时时宿主只结束外层
bwrap；宿主崩溃时内核给外层 bwrap 发信号。后者认的父是启动它的线程，所以启动必须经
`process/spawn_thread.rs` 的专用线程。

沙箱的 `/dev/shm` 是本次调用临时目录下的一个磁盘目录（启动器的 `--shm-dir`），不是内存文件系统：
写进内存文件系统的内容不受内存上限约束。临时目录因此必须在磁盘上：Skill 脚本的调用临时目录不放
系统临时目录（不少发行版的 `/tmp` 是 tmpfs），放 `<本机应用目录>/sandbox-tmp/` 下，每次调用一个 0700 的
子目录，执行完即删（`skill_script/call_temp.rs`）。本机应用目录自己在内存文件系统上时不换地方、不执行，
报 `SKILL_SCRIPT_SANDBOX_TEMP_ON_MEMORY_FS`。已知限制：认不出上层放在 tmpfs 里的 overlayfs；检查和
绑定之间有时间差；不限制脚本在临时目录里占用的磁盘空间。

`sandbox-tmp/` 下能进沙箱的只有宿主当场建的那个子目录，不按目录名放行别的路径。调用的另一个可写根
（对话的工作区）就是 `sandbox-tmp/` 或在它里面时不执行，报
`SKILL_SCRIPT_WORKSPACE_OVERLAPS_SANDBOX_TEMP`（`call_temp/apart.rs` 的 `keep_apart`）：那是把别的调用的
临时目录当成了工作区。工作区在它上面、又在本机应用目录外面（`~/.local/share`、主目录……）时照常执行，
靠下面的遮住名单让别的调用的临时目录看不到；正好是本机应用目录或在它里面时不执行（共用检查的
`SANDBOX_WORKSPACE_PROTECTED`，见下面「和三个平台共用的检查」那段）。
只读根和可执行根（Skill 快照、运行时、解释器所在的目录）同样查（同一个文件的
`read_roots_apart`）：它们是宿主自己定的，撞上时不另设错误码，报 `SKILL_SCRIPT_EXECUTION_FAILED`，本机日志记
是哪一类根。已知限制：执行层固定绑进沙箱的系统目录（`/usr`、`/etc` 等）不查，本机应用目录被指到它们
下面时脚本读得到别的调用的临时文件（要管理员特意这样配置才会出现）。沙箱外面另有一道：Linux 上 `sandbox-tmp/` 在产品目录保护里
（`DataRoot::protected_app_data_roots`），Agent 的文件工具和终端命令拒绝这个路径。沙箱策略不查那份名单，
所以两道都要有；各管什么写在 docs/data-lifecycle.md 的 1.3.4 节。

遮住名单：Skill 脚本的每次调用，`linux.rs` 都算一遍要让启动器遮住哪些目录（启动器的 `--mask`），算法在
`linux_mask.rs` 的 `plan`（纯函数），碰系统的那一半在 `linux_protected.rs`。输入是「要护住的目录」和「这次
调用交进沙箱的全部路径」，两边都按真实路径比。严格落在某条交进去的路径下面的才遮，沙箱里本来就看不到
的不遮（工作区不包住应用目录的调用一个都不遮）；要遮的约成互不包含的一组（启动器不收互相包含的）。

要护住的目录：数据根、Skill 快照基目录、`sandbox-tmp/`（`DataRoot::protected_app_data_roots`），整个本机
应用目录，再加框架自己用的五处（应用数据、配置、本机数据、缓存、日志；网页视图的数据和缓存、窗口状态、
下载好的更新包都落在这五处里）。后五处的位置只有框架知道，启动时由 `app_lifecycle/setup.rs` 向它要一次
并登记；还没登记、或者有一处要不到时，调用一律不执行（`SANDBOX_SETUP_FAILED`）。另加本地 AI 运行时装包用的
下载缓存（`ai_runtime::install::short_uv_cache_dir`，在系统缓存目录下，不在上面几处里）：里面的包应用
之后在沙箱外面装和跑，装包默认还是硬链接（缓存里的文件和运行时环境里的是同一份）。名单是一处一处
列出来的，应用以后在主目录里新开一处要读回来用的目录，要记得加进来。长驻 Worker 不带 `--mask`：它绑的
目录包住本应用目录时直接不启动（见下面 `check_roots`）。

名单只管应用自己的目录，不管别的程序放在主目录里的东西。已知并接受的口子（不是漏做）：工作区是整个主目录
（或包住别的程序目录的任何目录）时，那些目录里按路径放的 Unix socket（比如输入法放在 `~/.cache/ibus/` 下的）
脚本连得上，断网的调用也一样——这种 socket 走文件系统，不归网络命名空间管，文件看得见就连得上；只读交进去
也连得上；Landlock 到第 7 代都不管这种连接；对端看到的是同一个用户，分不出是沙箱里的脚本。能挡的只有把
socket 所在的目录遮住。用户 11-22 定：接受，写进告知，不另外遮目录，和抽象 socket、本机不要口令的端口算
同一类。所以不要顺手往名单里加别的程序的目录（`~/.cache/ibus` 之类）：遮不全，名单也会变成一份写死的、
跟着各桌面环境变的清单。`/run/user/<uid>` 不在主目录里、不交进沙箱，那里面的（会话总线、Wayland、PipeWire）
照旧看不见。用户看得到的告知和联网那一条一起写。实测见 docs/Linux沙箱已验证系统.md 的 3.9。

护不住就不执行（`SANDBOX_SETUP_FAILED`，本机日志记一个固定的原因词，不带路径），没有「遮不了就不遮、照样跑」
这条路：

| 日志里的原因词 | 情形 |
|---|---|
| `protected_is_root` | 要护住的目录就是交进去的某条路径本身（比如把数据根当成了工作区）。 |
| `link_inside_root` | 要护住的目录的写法经过符号链接，而链接自己在交进去的路径下面（比如 `~/.config` 是指到别处的链接、工作区包住它）：脚本可以删掉链接、在原位建真目录放自己的东西等应用来读，启动器只钉得住真目录。链接指到的路径中途再经过的链接也算：一级一级读链接里写的文字往下走（`linux_mask_links.rs`），不是一步解析到底。 |
| `behind_linked_root` | 包住它的路径是经符号链接交进去的：链接名下面那一处启动器遮不了。工作区在 `skill_script/service.rs` 里先解析成真实路径再给，正常走不到。 |
| `nested_behind_root` | 一个要护住的目录在另一个里面，中间还隔着一条交进去的路径。 |
| `protected_unresolved`、`root_unresolved` | 路径查不了（没权限、那个位置上不是目录、交进去的路径不存在）。 |
| `create_failed`、`protected_missing` | 见下一段。 |

要护住的目录还不存在、位置又在交进去的路径下面时，脚本可以抢先把它建出来。宿主先把它建出来（0700，沿途
缺的上级一并建）再遮；建不出来记 `create_failed`，建完重算还是缺（有人同时在删）记 `protected_missing`，都不执行。
只在真碰上时建，不在启动时把几处全建一遍。所以工作区包住这些位置的用户，会看到几个空的应用目录被提前建出来。

主目录当工作区：`keep_apart` 早先连「工作区在 `sandbox-tmp/` 上面」也拒，有了遮住以后这一向放开了（前提是主目录里
按路径放的 socket 怎么处置先定下来，用户 11-22 定了，见上面「已知并接受的口子」）。这样的调用里，整个本机应用
目录被遮住，本次调用的临时目录和 Skill 快照在它里面、各自单独交进去（启动器在遮住之后再挂它们），所以
脚本用得了自己的临时目录、读得到快照，看不到别的调用的临时目录和应用的数据（配真启动器的用例
`linux_mask_temp_e2e_tests.rs`）。

和三个平台共用的检查（`protected.rs` 的 `ProtectedRoots`，`SandboxPolicy::validate`）怎么接：可写根等于或落在
受保护目录里，共用检查在到后端之前就拒（`SANDBOX_WORKSPACE_PROTECTED`），Linux 不另做；可写根包住受保护目录时，
共用检查把被包住的目录交给后端，Linux 把它们并进自己的名单一起遮（`linux_protected::with_contained`）。两份
名单不一样长，谁多算谁的：共用那份多插件数据根（用户可以配到数据根外面）和安装目录，Linux 这份多装包用的
下载缓存，而且框架那几处有一处要不到就全不执行（共用那份是要不到就跳过）。整个本机应用目录两份里都有：
共用那份在 Linux 上也带它（`DataRoot::sandbox_protected_app_data_roots`），所以工作区放在本机应用目录里的
任何位置都在这里就拒，不只 `ss/` 和 `sandbox-tmp/`。这一向遮不了——遮的是落在工作区下面的目录，工作区自己
在要护住的目录里面时沙箱里只有工作区，谈不上遮；而本机应用目录下有应用之后在沙箱外面加载的文件（sidecar、
渠道连接器每次启动的解包目录 `unpack-tmp/`），脚本改得到就等于让应用替它执行。这一处不进产品目录保护：
解包目录里有内置 Skill 的文件，Agent 的文件工具要读。安装目录在
共用口径里只该拒写、还得读得到：启动器现在没有「可写目录里的某一处只读」的做法，整个遮掉运行时又读
不到，所以被包住的是安装目录时这次调用不执行（`SANDBOX_WORKSPACE_PROTECTED`）。装出来的包在 `/usr` 下面，
工作区包不住；开发构建的可执行文件在仓库的 `target/` 里，把仓库或它的上级当工作区就会碰到。

还没完的一处：开发构建的运行时在主目录里（工作区下面）时启动器不收（可写的路径和可执行的路径不能一个在
另一个下面），装出来的包运行时在 `/usr` 下面、不受影响。

同一个 `sandbox-tmp/` 不止一个进程用（第二个宿主进程、命令行版、dev 构建和安装版）。宿主被强杀留下的
子目录由以后的进程在首次调用时清，「残留」和「别的进程正在用」靠子目录上的文件锁分：调用期间宿主一直
拿着锁，清理的一方锁得上才删，锁不上（有人拿着或加锁出错）一律不删。不看目录有多旧，不记 PID
（`call_temp/in_use.rs`、`call_temp/sweep.rs`）。建的一方锁不上时分两种：文件系统加不了锁就照常执行
（清理的一方同样锁不上，不会误删），其他加锁错误这次调用不执行、刚建的子目录删掉，重试即可。

删子目录时，原来在里面跑的脚本可能还活着，两条路都有这个空档：调用被取消或超时时，宿主结束的只是
外层 bwrap，里面的进程要等内核把进程命名空间收掉才死；宿主被强杀后锁随它放掉，另一个进程这时做清理
也锁得上。所以删的这一路（调用结束和清残留用的是同一个 `remove_tree`）不能按路径去改脚本写得到的
目录：第一次删不掉、要把属主权限加回去时，每一级都先拿目录的描述符，子目录只经「上一级的描述符加
名字」不跟链接地打开，改权限和列目录都经描述符（`call_temp/owner_access.rs`）。脚本把子目录或上一级
换成指向别处的符号链接，宿主不会跟过去。已知限制：加回权限时同时开着的层数封顶 64 层，脚本建出
更深的目录、再把里面的权限去掉，这棵子目录宿主自己清不掉，以后每次清理都会再失败一次，要用户手动删
`sandbox-tmp/` 下对应的目录（`call-` 开头）。

长驻的 Worker（插件 Worker、策略不是「不受限」的全局 Worker）走同一个启动器、同一份探测结论，入口是
`linux_worker.rs`，调用方是 `plugin/process/linux.rs`。和一次性调用的差别：

- 三个标准流都留给调用方当管道，没有超时，宿主不读它的结果。启动器自己失败（退出码 125）对调用方
  就是 Worker 一启动就退出，报错行在它收到的 stderr 里；这里不读 stderr。
- Worker 自己退出时，调用方头一次看到就把退出码交回沙箱这一层（`plugin/process/linux_watched_child.rs`
  包着子进程，查退出和丢弃时各看一眼，只交一次；入口 `linux_worker_exit.rs`）：退出码是 125 就让
  探测结论作废，下一次启动先重新探测，探不过直接报 `SANDBOX_UNAVAILABLE`、不起进程；退出码非 0 就让
  整组上限的结论作废（见下面「整组资源上限」）。被宿主结束的没有退出码，不算。只凭退出码：Worker 自己
  也能以 125 退出，后果只是多探测一次，不会因此换一种方式启动。这一条只让探测结论及时作废、报对错误、
  不再白起进程；**挡不住调用方数够次数把 Worker 隔离**（崩溃次数在调用方那一层记，启动被拒也计数，
  那一处是三个平台共用的代码，由主线另修）。管不到的：探测过了、启动器却仍以 125 退出（宿主带的参数
  它不认，或目录在它那一层被拒），重新探测对这一类没用。
- 给 Worker 的只有：包目录（只读、可执行，也是工作目录）、解释器的安装根（解释器在系统目录里就不
  另给）、数据目录和宿主给它建的临时目录（可写的只有这两处）、系统目录、调用方点名的环境变量加
  `TMPDIR` 和 `HOME`；网络全部拒绝；内存上限用 `--rlimit-data`。
- 临时目录：沙箱的根是一棵只读的空目录树，只有绑进来的那几处，`/tmp` 不存在。每个 Worker 进程由宿主
  当场建一个 `<本机应用目录>/sandbox-tmp/worker-<12 位十六进制>`（0700），路径经 `TMPDIR` 告诉它，`HOME` 指到它下面的子目录；Python 的 `tempfile`、Node 的
  `os.tmpdir()` 认这个变量。它下面还有两个宿主当场建的子目录：`.dev-shm`（经 `--shm-dir` 绑到沙箱的
  `/dev/shm`，和一次性调用同一个名字）和 `home`（当 `HOME`，不是账号的主目录）；两处都随临时目录一起删，
  不放开新的可写位置，要长期留的东西应当写数据目录。它和脚本调用的 `call-` 目录在同一个基
  目录下，建、锁、清残留、删是同一份代码（`security/skill_script/call_temp/worker.rs`）：Worker 活着时
  宿主一直拿着目录上的锁（由 `plugin/process/linux.rs` 的 `PlatformController` 持有）；Worker 结束、
  调用方放手时删，删走同一个 `remove_tree`（这时沙箱里的进程可能还没死完，和上面说的空档一样）；宿主
  被强杀留下的，由以后的进程清残留时按名字认、锁得上才删。本进程第一次给 Worker 建临时目录时也清一次
  残留（只用插件、从不跑脚本的机器上，脚本那一路的清理永远不会发生），所以一个进程最多清两次。
  建不出来就不启动 Worker（`SANDBOX_SETUP_FAILED`），不退回「没有临时目录照样启动」：本机应用目录取不到、
  在内存文件系统上、目录建不出或锁不上（文件系统加不了锁的除外，和调用目录同一张表）。包目录、解释器
  安装根、数据目录和 `sandbox-tmp` 叠在一起（就是它、在它里面、在它上面）时也不启动，本机日志记是哪个
  目录（`linux_worker_roots.rs` 的 `check_apart_from_temp`）。
- 不给 `--rlimit-cpu`：它限的是累计 CPU 时间，长驻的进程迟早用完（CPU 百分比由整组资源上限管，见下面）。
- `/dev/shm` 给的是磁盘上的目录（临时目录下的 `.dev-shm`），不是沙箱自带那个内存里的：写进去的东西不算进 `--rlimit-data`，也不设大小上限（和一次性调用一样，见下面「已知限制」）。Python 的多进程锁和进程池因此可用。
- 包目录是只读、可执行地绑进去的，内核要看文件自己的执行位，而包里带来的文件常常没有（打包时每个
  条目写死 0644），所以 Worker 包落盘时补上（`security/worker_exec.rs`：清单里按可执行文件启动的
  入口，加包目录下以 ELF 头开头的普通文件）。Skill 包不补：脚本由解释器执行，不需要执行位（已知
  限制：Skill 包里带的原生程序装完没有执行位，脚本直接执行它会 `EACCES`，首版不补）。插件包里带的
  Skill 只有一个 `.md`，装的时候内容另写成 `SKILL.md`，没有可补的。
- 解释器的安装根是按目录名推的（在 `bin` 里就取上一级，标准库在 `<安装根>/lib` 下）。推出来的目录、
  包目录、数据目录只要包住或就是用户的主目录、配置目录、数据目录、缓存目录，或者是根目录，就不启动
  （`check_roots`）：解释器落在 `~/bin`、`~/.local/bin` 时，推出来的是主目录或 `~/.local`，绑进去等于把
  用户的文件和本应用的数据交给 Worker 读。本应用自己的目录也在这份名单里（数据根、Skill 快照基目录、
  `sandbox-tmp/`，和产品目录保护同一份，`DataRoot::protected_app_data_roots`）：解释器装在
  `<数据根>/bin` 或 `<本机应用目录>/bin` 下时，推出来的就是整个数据根或本机应用目录，同样不启动；应用
  目录里面的目录（装在数据根下的插件包、插件的数据目录）照常能绑。数据目录和可执行的目录互相包含时
  也不启动。检查在 `linux_worker_roots.rs`。不过时本机日志记一条警告：哪个目录（包、解释器、数据）、
  路径、撞了哪一类（不是绝对路径、是根目录、包住主目录 / 配置 / 数据 / 缓存 / 本应用目录、数据目录和
  可执行目录重叠）；给插件一侧的仍是统一的 `SANDBOX_SETUP_FAILED`，不带路径。
- 沙箱这一步没让 Worker 起来时（启动器不在、探测没过、目录不合要求、启动器进程起不来），
  `plugin/process/linux.rs` 在本机日志记一条警告，只带 `SANDBOX_*` 码，不带路径：调用方拿到的只是一串
  错误文字，记不记由它。
- 结束方式一样：调用方结束外层 bwrap，里面的进程由 `--die-with-parent` 和进程命名空间带走；调用方
  不调 `terminate` 直接放手时，`kill_on_drop` 做同一件事。

整组资源上限（`linux_cgroup.rs`，一次性调用和长驻 Worker 都套）：

- 启动器的 `--rlimit-*` 都是按单个进程算的。要限「这一次调用（或这一个 Worker）的所有进程加起来」，在启动器
  前面套一层 `systemd-run --user --scope`，由 cgroup 执行。它登记完 scope 就 execve 成后面的程序，进程号
  不变，所以子进程、退出码、三个标准流、`--die-with-parent` 那条链都和不套时一样，启动器的命令行一个字
  不变（不升契约代数）。
- **这一层不是隔离，给不出时照常执行。** 文件、网络、进程空间的隔离都在启动器里，和有没有这一层无关。
  探到本机给不出时，调用照常经启动器在沙箱里执行，只带原来的 `--rlimit-*`，日志记一行，状态报告的
  `groupLimits` 写明（原因码 `CGROUP_*`，`docs/error-codes.md` 55.4）。这和「不经沙箱执行」不是一回事，
  后者任何时候都不允许。
- 给不给得出靠探测（`linux_cgroup_probe.rs`），不看发行版名字和 systemd 版本号：`systemd-run` 在不在、够不
  够得着用户管理器、memory 和 cpu 控制器交没交给用户、真起一个 scope 看参数是不是逐字节原样到达（新版
  `systemd-run` 默认会展开命令行里的 `$…`，认 `--expand-environment=no` 的版本每次都带它）。结论整个进程
  记一份（`linux_cgroup_gate.rs`），给得出、给不出都记。
- **不得重跑。** `systemd-run` 自己失败时退出码是 1，和脚本自己退出 1 分不开。带了这一层的调用不管怎么失败，
  结果都照实交回，绝不去掉这一层再跑一遍（脚本可能已经执行过）。只做一件事：退出码非 0 时让结论作废，
  下一次调用前重新探测（一次性调用在 `linux.rs`，Worker 在 `linux_worker_exit.rs`）。超时被结束的不触发重新
  探测。状态查询每次都重探并把结论写回（`linux_cgroup_report.rs`）。
- **「给不出」的结论有期限**（`linux_cgroup_gate.rs` 的 `REFUSAL_TTL`，10 分钟）：过了期，下一次调用前重探；没有
  调用就不探，不起定时器。为的是探测那一刻试的那一次没等到（`CGROUP_PROBE_TIMEOUT`，比如机器正卡）时，这
  一层不至于一直不套到用户去看状态页。所有原因码一个期限，不按码分：前三种（`systemd-run` 不在、够不着
  用户管理器、memory 没交给用户）重探只是看几个文件，不起进程；后三种最多起四个很短的进程，最坏是试的
  那一次又等满时限（5 秒），赶上的那一次调用慢这么多。「给得出」的结论不过期。
- CPU：`CPUQuota` ＝ 百分比 × 核数（百分比的意思是占整台机器的份额，和 Windows 后端一致；超过 100
  按 100 算）。
- 内存：两条路都给（`MemoryMax`、`MemorySwapMax=0`、认的话加 `OOMPolicy=kill`），数是每进程上限 × 4 ＋ 64 MiB
  （`policy.rs` 的 `group_memory_bytes`，各平台共用一个算法）；清单里的内存值仍然是按进程算的那一项的含义，
  整组那一项只兜底。状态报告的 `memoryEnforced` 随探测结果。
- **整组内存超限怎么报**（`linux_cgroup_run.rs` 的模块说明是准的那一份）：每次调用（每个 Worker）的 scope 放在
  自己的一层 slice 里（`linux_cgroup_slice.rs`），超没超限读这层 slice 的 `memory.events`（`linux_cgroup_oom.rs`；
  不读 scope 自己的，scope 没了计数也没了）。一次性调用运行期间盯着，盯到就结束，退出后再读一遍；超限一律报
  `SANDBOX_MEMORY_LIMIT_EXCEEDED`（对外 `SKILL_SCRIPT_MEMORY_LIMIT_EXCEEDED`，HTTP 422，不可重试）、不交输出，
  不管退出码是几。报之前这一组必须已经没有进程，确认不了就报 `SANDBOX_WAIT_FAILED`、不报超限。Worker 超限只
  记日志、收掉 slice，不改给调用方的东西。每条出口都收 slice；宿主被强杀留下的由下次启动清
  （`linux_cgroup_sweep.rs`，只清「建它的进程已经不在了」的）。
- 整组内存上限的已知限制（要进发布说明）：超限的那次运行输出一点都不给；退出后读不出计数时
  （日志码 `CGROUP_EVENTS_UNREADABLE`）判不了超没超限，报的是脚本自己的结果；Worker 超限和它自己退出，调用方
  分不出来，只有日志里有一行；套了这一层每次调用多花几十毫秒（虚拟机里用探针量的，不是经应用量的）。
- 调用方要传的环境变量里有 `XDG_RUNTIME_DIR` 或 `INVOCATION_ID` 时，那一次调用不套这一层并记一行日志（只记
  变量名）：前者 `systemd-run --user` 要靠它找用户管理器，只进启动器进程的环境、不点名转给脚本。现在调用方的
  变量名都在宿主代码里写死，这一支走不到。
- 用例：参数怎么拼和结论怎么记 `linux_cgroup_tests.rs`，「给不出」的期限 `linux_cgroup_gate_tests.rs`，探测
  `linux_cgroup_probe_tests.rs`，接进两条执行路径
  `linux_cgroup_exec_tests.rs`，状态报告 `linux_cgroup_report_tests.rs`；假的 `systemd-run`、运行时目录和 cgroup 树
  在 `linux_cgroup_test_support.rs`。都只验宿主这一侧，真 `systemd-run` 的行为由虚拟机里的端到端用例管。

长驻 Worker 的已知限制（要进发布说明）：

- **CPU 百分比在 Linux 上要系统给得出整组资源上限才生效。** 靠套在启动器前面的 systemd scope 加 cgroup
  （见下面「整组资源上限」）；系统给不出、或没把 cpu 控制器交给用户（Ubuntu 22.04 实测如此）时不限，Worker
  能吃满它拿得到的 CPU，状态报告的 `groupLimits.cpuEnforced` 写明。按进程算的内存上限一直生效。
  （Windows 两样都限；macOS 两样都不限。）
- **Linux 上的实际内存上限＝清单值＋运行时自己占的一截。** `--rlimit-data` 限的是数据段的地址空间：
  每个线程的栈（默认 8 MB）、运行时给自己留的堆都算在里面，不管真用了多少，解释器还没执行插件的
  一行代码就占掉一截。所以宿主按入口用的运行时加一截固定余量（`plugin/process/linux_memory.rs`）：
  Node 96 MB、Python 64 MB；入口本身是可执行文件的不加（它占多少由作者自己的程序决定，作者自己量）。
  清单值的意思保持「留给插件自己的量」，不用为 Linux 另改；别的平台不加。策略不是「不受限」的
  全局 Worker 走的是同一个启动函数（`global_worker/manager/spawn.rs` 调 `plugin::process::spawn_worker`），
  同样加这一截，按入口文件的扩展名认运行时（用例在 `global_worker/manager/spawn_linux_tests.rs`）。
  数字的来历（11-23 在
  u2404 虚拟机里用真启动器量，协议走管道，和产品一致；一台机器，自带 Node v22.23.0、系统的
  Python 3.12.3，换 Node 大版本或 Python 版本要重量）。取数的规则两种运行时同一条：样本 Worker 跑完
  全部检查时的 VmData 峰值，向上取到 32 MB 的整数倍；再验一道「跑完全部检查后还占得住清单值」：
  - Node 自己占的：空转 6 个线程时 VmData 约 49 MB；一碰异步文件读写，线程池涨到 10 个线程、
    约 84 MB；样本跑完全部检查约 88～91 MB。向上取到 32 MB 的整数倍是 96。
  - 不加余量会怎样：上限 64 时，不起线程、不做异步读写的能跑（首版带的四个插件 `worker-ocr`、
    `starter-cards-demo`、`obsidian-notes`、`qqdocs` 在 64 都起得来、每一帧都有应答），做异步读写的
    进程直接死（退出码 134，一帧都不答，没有任何报错文字）；上限 96 起得来，跑全部检查时死（一次是
    worker 线程 `ERR_WORKER_OUT_OF_MEMORY`，一次是 `std::bad_alloc`）；128 全过。
  - 余量 64 不够、96 够：样本跑完全部检查后再占住清单写的那么多，上限 64＋64 和 128＋64 都死
    （退出码 134），64＋96 和 128＋96 都占到了（128＋96 时峰值 VmData 约 217 MB，上限 224 MB）。
  - Python 自己占的：光解释器约 5 MB，样本 Worker 起来后约 7 MB，跑完全部检查的峰值约 32.7 MB
    （33512 kB）。峰值在那个两进程的进程池活着的时候：池子自己起 3 个管理线程，每个线程的栈 8 MB
    算在里面，池子关掉以后这一截也不还。向上取到 32 MB 的整数倍是 64。样本原样在上限 64、56、48、
    40 全过，32 只有进程池那一项不过（`can't start new thread`，进程不死），和读到的峰值对得上。
  - 余量 32 不够、64 够：样本跑完全部检查后再占住清单值，上限 64＋32 只占到 63 MB、128＋32 只占到
    126 MB（`MemoryError`，进程不死）；64＋64 和 128＋64 都占满了，离上限各剩约 31 MB。作者自己
    每起一个线程另加约 8 MB，不在这个数里。量的是虚拟机里系统的 Python，不是包里带的那份；真包
    出来后要在包里那份上重量一次。

  上面都是手拼启动器参数量的。经宿主启动代码的只有一条：清单 64 档的 Node Worker 做「8 个并发异步读
  加 1 个 worker 线程」再占住 64 MB，是 `plugin/process/linux_e2e_memory_tests.rs`，11-23 在同一台
  虚拟机里过了（入口是用例里内嵌的小脚本，不是样本包本体）。
- **单线程的 Worker 在 Linux 上实际能用到的比清单多。** 余量是按「线程池起满」给的：不起线程的
  Node Worker 自己只占约 49 MB，多出来的四十多 MB 它也能用。清单值在 Linux 上是「至少有这么多」，
  不是精确的上限。
- **内存不够时 Worker 是无声退出的。** 进程直接死（常见退出码 134），多半一个字都不输出；调用方
  看到的是 `PLUGIN_WORKER_EXITED`，不带「内存不够」的提示（宿主分不出是不是内存的原因，硬加多半
  误导，首版不加）。
- **开发构建没有内置解释器时，Linux 上脚本入口的插件 Worker 起不来。** 调用方找不到内置解释器时退回
  只有名字的 `python`，这里不接受没有目录的解释器（不去 `PATH` 里找，那等于让环境决定沙箱里执行什么），
  直接拒绝。正式安装包带内置解释器，不受影响；入口本身是可执行文件的 Worker 也不受影响。
- **Worker 的临时目录不限磁盘用量。** 宿主不限制 Worker 在 `TMPDIR` 里写多少（`/dev/shm` 和 `HOME` 都是它下面的子目录，同样不限），写满的是用户主目录所在
  的盘；数据目录同样不限。目录随 Worker 结束删除，Worker 重启后拿到的是另一个空目录，要留到下次的东西
  得写数据目录。写死 `/tmp` 路径的代码在 Worker 里仍然失败（沙箱里没有 `/tmp`）。

状态报告给设置页和诊断用，入口是命令 `sandbox_status_query`（`commands/sandbox_status.rs`，所有平台都
注册），返回体类型在 `status.rs`。Linux 上由 `linux_status.rs` 每次重新探测，报沙箱能不能用、原因码
（整表见 docs/error-codes.md 的 55.3 节）、这个系统是否在已验证名单里（`linux_os_release.rs`），原因是
AppArmor 时再只读地看那份配置的五样状态并给出建议的种类（`linux_apparmor_check.rs`）。别的平台不
探测，返回固定的「不适用」（`system` 为 `not_applicable`）。它只是展示用的数据：功能能不能跑只由上面
的执行路径决定，「未经验证」也只是标注，不影响沙箱开不开。

沙箱不可用时给模型和用户的原因（本地 Skill 脚本）：执行路径对外只有一个不带数据的「不可用」，探测没过
的原因码原先只进日志。现在探测结论旁边多记一笔「最近一次是为什么」（`linux_unavailable_reason.rs`），
本地 Skill 脚本的路由返回 `SKILL_SCRIPT_SANDBOX_UNAVAILABLE` 时把它放进错误体的可选字段 `reason`
（`security/server/routes/skill_script_local_reason.rs`），Sidecar 查表接一句原因，并指到「设置 › 高级与诊断 ›
沙箱状态」（修复步骤在那一页上，AppArmor 的五种情况只在那里分）。几条规矩：

- 只记写死在单子上的 14 个码，槽里存的是单子的序号，启动器吐出来的原文到不了外面；单子外的码不记。
- 探测过了就清，路由每处理一次本地调用也先清，所以带出去的只会是这次调用期间记下的原因。同样对外
  报「不可用」的别的失败（启动器执行时自己报错、应用自己的目录护不住、CONNECT 代理没起来）不带原因。
- 槽整个进程一个。几个调用同时进来时可能读到空（落回笼统那句），不加锁。
- 这笔记录不参与「能不能用」的判断；错误码一个没加；别的平台和企业 Skill 那条路的返回体不变。
- 没做的：企业 Skill 那条路不带原因；长驻 Worker 被沙箱拒绝时调用方看到什么还没动。

## 不保证

- 不判断脚本业务语义、正确性、幂等性或输出真实性。
- 不自动安装依赖，不提供长期网络凭据，不跟踪 workspace 产物。
- 不把 Skill 包内声明视为授权；`network_hosts` 也不再限制联网目标。
- 不保证脚本访问的网站证书有效：代理不拆 https，校验由脚本的客户端自己做。
- 自己解析代理变量的库（如 axios）可能不发 CONNECT，请求会被代理拒绝或被 OS 层拦下。
