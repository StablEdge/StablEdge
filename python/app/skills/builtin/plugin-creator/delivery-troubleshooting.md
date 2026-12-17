# 校验、交付与排障

## 打包路径与边界

插件只有一条打包路径：Host `plugin_pack`。官方发布签名属于 StablEdge 内部流程，不对插件开发者
开放，也不要把它描述成第三方 Publisher 的签名方案。

### Host `plugin_pack`

1. 先确认当前会话真实暴露 Host `plugin_pack` 工具并读取它的 schema，不猜参数。
2. `source_dir` 必须是已存在的目录，`output_path` 的上级目录也必须已存在。两者可以放在任意普通
   目录，不要求处于固定目录或当前 workspace，但都不能落在应用数据目录、应用资源目录、应用程序
   所在目录、`%WINDIR%`、`%ProgramFiles%`、`%ProgramFiles(x86)%` 之下。路径不存在或落在这些目录里时
   返回 `PLUGIN_PATH_OUT_OF_SCOPE`。
3. `output_path` 自己写成 `.seplugin` 结尾。Host 不检查扩展名，但双击安装只认 `.seplugin`，能力中心
   的选文件框只认 `.seplugin` 和 `.zip`。
4. 打包只取源目录顶层的 `plugin.json` 和 `payload/`。顶层其余文件和目录不进包，也不报错；
   `payload/` 下的文件全部进包，没有忽略规则。`files` 由 Host 按 `payload/` 的实际内容重建，源码里
   留空或过期都可以。
5. 产出的 `.seplugin` 都带签名：Host 用本机钥匙串里的创作者密钥签名，并写入 `publisher_key_id` 和
   `signature`。这是本机创作者签名，不是官方签名，安装时按开发者来源处理，仍要展示来源、权限、
   网络声明并由用户确认。私钥不导出，不出现在参数、日志或 Agent 上下文里。不存在“未签名的
   `plugin_pack` 产物”。
6. 成功返回 `package_path`、`plugin_id`、`version`、`package_sha256`；失败返回 `code`、`message`、
   `retryable`。工具失败、未返回成功或输出文件不可验证时，只能报告“源码已创建，尚未形成可安装包”。

只想校验、暂不交付时，同样调用 `plugin_pack`，把 `output_path` 指向临时文件；它会执行下面
「打包时做的检查」里的全部步骤，失败时返回结构化错误码。打包通过不等于能装上：最低应用版本、
保留名称、发布者是否变更只在安装时检查，见「排障顺序」第 1 节。

如果当前环境没有 `plugin_pack`，只能报告上述状态。
不要用普通 ZIP 改后缀、伪签名或自建 Gateway/Python/Node 脚本冒充完成。

### 打包时做的检查

`plugin_pack` 按下面的顺序执行，任一步失败就停下，不写出文件：

1. 路径范围（见上面第 2 条）。
2. 扫描源目录：`plugin.json` 必须是普通文件且不超过 256 KiB；`payload/` 里不能有符号链接、
   特殊文件或非 UTF-8 文件名；`payload/` 合计不能超过 256 MiB。
3. `schema_version` 必须是 3。
4. 按 `payload/` 重建 `files`（路径到 SHA-256）。
5. 校验 `i18n` 声明的界面词表文件。
6. 校验图标：打包时图标必填，规格见 `manifest.md`；接着按文件头检查示例卡背景图（`starter_cards[].background`）。
7. 校验整份清单（字段、权限、Worker、窗口、平台等，规则见 `manifest.md` 与各分册）并签名。
8. 写成 ZIP 后回读：核对封闭文件集、包内 Skill、签名和每个文件的哈希。
9. 先写临时文件再整体替换到 `output_path`。

### 打包错误

| Code | 什么时候出现 | 怎么办 |
| --- | --- | --- |
| `PLUGIN_PATH_OUT_OF_SCOPE` | 源目录或输出的上级目录不存在、源路径不是目录，或路径落在受保护目录里 | 换到普通目录，先建好输出目录 |
| `PLUGIN_PACKAGE_UNREADABLE` | 源目录不合规：缺 `plugin.json`、`plugin.json` 过大、`payload/` 里有符号链接或特殊文件、`schema_version` 不是 3、包内 Skill 不合规（message 以 `agent skill is invalid` 开头） | 按 message 改源码 |
| `PLUGIN_MANIFEST_INVALID` | 清单任何一处不合规。打包时词表、图标、平台问题也报这个码，靠 message 区分：`plugin i18n is invalid: …`、`plugin icon is invalid: …`、`plugin starter card image is invalid: …`、`plugin platform is unsupported`、`manifest field is invalid: <字段>` | 按 message 指出的字段改 `plugin.json` |
| `PLUGIN_PACKAGE_TOO_LARGE` | `payload/` 合计超过 256 MiB | 减小资源，或把大文件改成运行时下载 |
| `PLUGIN_PACK_FAILED` | 宿主一侧出错：读写文件、生成 ZIP、回读核对或取签名密钥失败 | 不是源码问题；确认输出目录可写、输出文件没被占用后再试 |
| `PLUGIN_PERMISSION_DENIED` | 打包请求没通过宿主内部鉴权 | 不是源码问题，改源码没用；如实报告给用户 |

同一个问题在打包和安装时的码不同：词表问题打包报 `PLUGIN_MANIFEST_INVALID`，安装报
`PLUGIN_I18N_INVALID`；图标问题安装报 `PLUGIN_ICON_INVALID`；示例卡背景图问题安装报
`PLUGIN_STARTER_IMAGE_INVALID`；平台不符安装报
`PLUGIN_PLATFORM_UNSUPPORTED`。`platforms` 必须包含当前这台机器的平台，这一条打包时就查，所以在
Windows 上打不出只声明了 macOS 的包。

## 创作模式预览

入口在「设置 → 插件」的「插件创建模式」卡片：点「开始创建插件」，用「打开已有项目」选工程根目录
（放 `plugin.json` 的那一层），再点「启动预览」。启动前会弹出「选择哪些 Worker 以本电脑模式预览」，
可以一个都不勾。卡片上还有「校验项目」「打包项目」「停止预览」「撤销授权」「安装到预览环境」
「退出创建模式」。

预览不用安装就能看界面、调 Worker，但它有自己的规则，表现和安装后不完全一样；交付前仍要真实
打包，走一遍下面的「安装 Smoke」。

启动预览时，宿主先用 `plugin_pack` 同一套打包流程把工程打成预览包再加载。所以清单、图标、词表或
文件位置有问题时预览起不来，错误串是 `STUDIO_PREVIEW_FAILED: <打包错误码>: <原因>`，按上面
「打包错误」处理。清单里没有 Workspace 时，预览只有 Worker、没有界面。另外几个码：

- `STUDIO_GRANT_REQUIRED`：还没选工程目录，或选过的目录已经不在了；
- `STUDIO_PREVIEW_REQUIRED`：还没选工程目录就启动预览，或没有正在运行的预览却点了「安装到预览环境」；
- `STUDIO_DISABLED`：设置里没开创作模式（message `Plugin Studio is disabled in settings`），或选的工程目录宿主不允许访问
  （message 带原因）；
- `STUDIO_IO_ERROR`：没有更细分类的读写失败，message 带原因；校验时读不到本机的签名密钥也是这个码。

1. **授予规则与安装后相同**，只是不弹授权页、可选权限一律视为已同意，并且只授予预览支持的能力：
   `storage.kv`、`storage.blob`、`net.fetch`、`net.local`、`system.metrics.read`、`agent.trigger`、
   `agent.context`、`agent.events`、`ui.open_external`。清单没声明的照样不授予。
   `agent.lite`、`account.balance`、`account.usage.models`、`account.usage` 不在名单里。
2. **权限归属也和安装后一样**：Workspace 作用域权限按 workspace 授给界面，不看 `worker` 字段；界面
   要用 `net.fetch`、`net.local`、`system.metrics.read`，必须以 `worker: "host"` 声明。Worker 在预览里
   能用上的只有 `storage.kv`、`storage.blob`、`net.fetch`、`net.local` 四项，而且每项都要按这个 Worker 的 id 声明
   （`agent.context`、`agent.events` 按 Worker id 声明也会授给它，但预览里 Agent 绑定不了界面，
   `host.agent.context.get` 只会返回 `PLUGIN_WORKER_CONTEXT_UNAVAILABLE`，`control.agent_event` 也一条都收不到，
   见 `worker-security.md`「读 Agent 绑定的界面快照」「接收 Agent 事件」）；其余 Worker 权限（如 `fs.source.read`、`service.invoke`）在预览里
   Worker 拿不到（归属规则见 `manifest.md`「requested_permissions」）。
3. **名单外的能力不可用。** 界面调用返回 `PLUGIN_WORKSPACE_PERMISSION_DENIED`，message 的文字不固定，
   只按 `error.code` 判断。Worker 侧被拒时错误串为
   `PLUGIN_WORKER_PERMISSION_DENIED:unavailable in studio preview`，以 JSON-RPC error `-32010` 到达
   Worker；按前缀判断，不要整串相等比较。下表是安装后能用、预览里不能用的部分：

   | 能力 | 预览里的表现 |
   | --- | --- |
   | 凭据（`credentials[]`、OAuth） | Worker 的 `host.net.fetch` 带 `credential_refs` 时返回 `PLUGIN_CREDENTIAL_PLUGIN_DISABLED` |
   | 定时触发（`triggers[]`） | 不运行，也不报错；Worker 调 `host.schedule.upsert` / `host.schedule.remove` / `host.schedule.pause` 返回 `PLUGIN_WORKER_PERMISSION_DENIED:unavailable in studio preview` |
   | 事件通道（`event_channels[]`） | 不连接，收不到事件，也不报错 |
   | Agent 操作预览插件 | 不可用，见第 8 条 |
   | Agent Lite 与账号接口（`agent.lite.*`、`account.*`） | 界面调用返回 `PLUGIN_WORKSPACE_PERMISSION_DENIED`；要在正式安装后验证 |
   | Global Worker Service | 界面 `worker.invoke` 带 `service_id` 被拒（`PLUGIN_WORKSPACE_PERMISSION_DENIED`）；Worker 调 `host.service.invoke` 返回 `PLUGIN_WORKER_PERMISSION_DENIED:unavailable in studio preview` |
   | 文件对话框（`files.dialog`） | `files.openFile` / `files.exportBlob` 被拒。Worker 的 `host.fs.stat` / `host.fs.read` 不在此列：它们在安装后同样用不了（见 `worker-security.md`「Host Broker 调用」） |
   | `runtime.ai` | 界面的 AI Runtime 调用被拒 |
   | 独立窗口、编辑器写回、截图 Provider（`ui.window*`、`editor.write_document`、`agent.capture`） | 不可用 |

4. **Worker 运行档位。** 预览不读安装授权。`sandbox`、`trusted` Worker 在预览里都按沙箱运行，不需要
   授权。`dev_unrestricted` Worker 要在启动预览时弹出的「本电脑模式」确认框里勾选，才在这次预览里按
   `unrestricted` 运行；确认框默认不勾选，不记住上次的选择。没勾选的 Worker 发起 `unrestricted` 调用
   返回 `PLUGIN_WORKER_POLICY_DENIED`，不会降级成沙箱运行；按 `sandbox` 调用它仍是
   `PLUGIN_WORKER_ISOLATION_POLICY_MISMATCH`。确认审计写不进去时，这次预览不开本电脑模式。
5. **勾选只管这一次预览**：不写授权表、不写配置，预览一结束就失效（哪些操作会结束预览见第 10 条）。
6. **会话时长。** 界面每次获准的调用都会给会话续期：剩余不足 1 小时时续到 2 小时，所以闲置 1 到
   2 小时后会话过期。从开始预览起最长 12 小时，满 12 小时后调用一律过期。过期后的调用返回
   `PLUGIN_WORKSPACE_SESSION_EXPIRED`，只能重新预览。
7. **插件 id。** 预览里的插件挂在宿主保留的预览 id 名下，`ready()` 返回的 `plugin_id` 是这个保留 id，
   不是清单里的 `plugin_id`。清单不能使用这个保留 id，安装和打包都会以
   `PLUGIN_MANIFEST_INVALID`（`manifest field is invalid: plugin_id`）拒绝。
8. **Agent。** `agent.trigger` 可以用：每次预览新开一个对话，同一次预览里的触发复用它，预览结束后
   对话保留，要删得用户自己手动删，照常消耗用户的额度；宿主只记触发审计。预览里的
   `agent.trigger` 和正式安装后走同一套发送流程：不限频，对话正在跑时排队而不是报忙；
   与安装后不同的有四点——正文前带预览抬头、一次预览只用一个对话、不带工作区绑定、发送后不切到对话页，
   且仍不支持带截图。`agent.lite.*` 在预览里不支持（见第 3 条）。反方向不通：
   Agent 读不到预览插件的快照，也调不了它的动作，两者返回的都是 `PLUGIN_WORKSPACE_REQUEST_FAILED`；
   `plugin_worker` 也调不到预览里的 Worker：带界面绑定的调用先在绑定校验被拒
   （`PLUGIN_WORKER_BINDING_DENIED`）；以预览保留 id 调用时，宿主只接受界面发起的预览调用，返回
   `PLUGIN_WORKER_PERMISSION_DENIED:unavailable in studio preview`；以清单里的 `plugin_id` 调用时走的是
   已安装插件，本机没装就是 `PLUGIN_WORKER_BINDING_INVALID`。界面订阅 `agent.events` 也不会收到
   事件。有 `agent.context` 时 `context.publish` 照常成功，只是 Agent 读不到。
9. **和已安装的同 id 插件互不相干。** 预览不读本机同 id 已安装插件的授权、KV、Blob 和数据目录，
   预览里写的数据也不会进入已安装插件。
10. **测试数据是一次性的。** 停止预览、重新预览、用「打开已有项目」换目录、点「撤销授权」、关闭创作
    模式、切换账号，这六种操作都会结束预览：宿主清掉这次预览的 KV、Blob、授权和数据目录，并停掉
    预览里的 Worker。
11. **插件词表。** 预览界面的词表只从这次预览的预览包里读（按清单的 `i18n` 声明并校验文件哈希），
    不会读到同 id 已安装插件的词表。词表格式不对、locale 与声明不符或文件与清单不一致时返回空
    词表。
12. **预览通过不等于交付完成。** 上表里的能力和真实授权页只有安装后才能验证。「安装到预览环境」
    不是安装：它只把这次的预览包复制到预览缓存里并写一个标记文件，不进已安装列表，能力中心里看不到，
    不能代替安装 Smoke。要验证安装，用「打包项目」或 `plugin_pack` 出包后走正式安装。

**谁点都一样。** 用户授权 Agent「控制电脑」后，Agent 替用户点「启动预览」、勾选「本电脑模式」，都视同
用户本人操作；宿主不拦截，也不区分是谁点的，只记审计。

## 安装、启用、升级、卸载

### 从哪里装

- 能力中心的插件管理里选文件安装（选文件框只列 `.seplugin` 和 `.zip`）；
- 在资源管理器里双击 `.seplugin`（应用注册了这个扩展名）；
- 在应用里打开本机的 `.seplugin`：点对话里的产物卡片或文件链接，或在文件树里打开它。所以打完包后可以
  让用户直接在对话里点这个包文件来装（远程项目里的包要先下载到本机）。

这几条路都会先打开安装确认页，列出来源、权限、网络声明和 trusted Worker，由用户在确认页上确认。交付时把
`.seplugin` 的路径告诉用户。

确认页底部可能有几条确认项，要全部勾上「安装」和「安装并启用」两个按钮才能点：同一版本已经装过时的覆盖提示、
未签名包的警告、带界面的签名包的外链图片告知、trusted Worker 的同意。用户说「安装按钮是灰的」，
先让他看这几条有没有勾全。重装或升级时，已经授予过的可选权限会预先勾上。

### 装完是停用状态

安装和升级完成后，插件一律处于**停用**状态，原来是启用的也一样（只有随应用升级、没有新增权限的内置
插件例外）。确认页上点「安装并启用」会接着启用；只点「安装」就要到已安装列表里手动启用。停用时：

- 入口（侧栏、顶栏、窗口）不出现；
- 包内 Skill 是关着的，Agent 看不到这个插件，也拿不到绑定；
- Worker 不运行，事件通道断开。

所以“装上了却看不到”“Agent 不认识这个插件”先查插件是不是还停用着。

### 启用失败

| Code | 含义 | 怎么办 |
| --- | --- | --- |
| `PLUGIN_DEPENDENCY_BLOCKED` | `required_services` 里有必需服务没装、装的版本都不满足版本要求，或装了但没启用。安装时不报，启用时才报，message 写明是哪几个服务。`retryable` 是 `false`。宿主查依赖时读本机数据库失败也是这个码，这时 message 是数据库的报错 | 先装好并启用对应的 Global Worker Service，再启用插件；原样重试没有用 |
| `PLUGIN_WORKER_GRANT_RESUME_FAILED` | 停用时暂停的授权在启用时恢复失败，发生在拉起 Worker 之前；插件状态和授权都停在启用前的样子（原来是 `disabled` 的还是 `disabled`，原来是 `failed` 的还是 `failed`） | 可以重试启用 |
| `PLUGIN_WORKER_START_FAILED` | 启动声明为随启用运行的 Worker 失败，插件状态变成 `failed`。真正的原因在 message 里，是 Worker 那一侧的码：握手不对是 `PLUGIN_WORKER_HANDSHAKE_INVALID:<字段>`，`worker.health` 5 秒内没应答是 `PLUGIN_WORKER_TIMEOUT`，status 不对是 `PLUGIN_WORKER_HEALTH_INVALID:<status>`，入口扩展名不支持是 `PLUGIN_WORKER_RUNTIME_UNSUPPORTED`，本电脑模式的 Worker 写了 `on_startup` 而用户还没授权是 `PLUGIN_WORKER_POLICY_DENIED`；注册表里找不到这个版本的记录是 `PLUGIN_WORKER_BINDING_INVALID`，存下来的清单解析不了是 `PLUGIN_WORKER_INVALID_MANIFEST`（后两种和 Worker 代码无关） | 按第 6 节查 Worker，修好后重新启用 |
| `PLUGIN_REGISTRY_FAILED` | 宿主读写插件注册表失败，和插件内容无关 | 可以重试 |
| `PLUGIN_SKILL_LIFECYCLE_FAILED` | 启用时打开或同步包内 Skill 失败，插件已退回 `disabled`。停用时也会报这个码，结果不一样：关闭包内 Skill 失败，插件停在 `disabling`；关闭之后同步失败，插件恢复成 `enabled` | 可以重试刚才那个操作 |
| `PLUGIN_TOPBAR_CONFLICT` | 顶栏同一分区已被别的启用中的插件占用（`full` 和任何分区都冲突），`details.conflictingPluginIds` 列出占用者 | 用户确认替换后，对方被停用 |
| `PLUGIN_NOT_FOUND` | 插件不存在或已卸载 | 重新安装 |

插件状态有 `enabling`、`enabled`、`disabling`、`disabled`、`failed`、`uninstalling`、`uninstalled`。

### 停用只暂停授权

停用插件时，宿主把这个插件的授权**暂停**：Worker 的运行档位（trusted、本电脑模式）、Worker 授权页
授过的权限、以 `worker: "host"` 声明的宿主权限（含可选项的勾选状态）在停用期间一律不生效，重新启用时
原样恢复。用户自己撤销过的不会恢复。卸载才彻底清掉授权，重装后要重新授予。

- **本电脑模式要再确认一次。** 在应用界面里启用（能力中心的开关、安装确认页装完即启用）声明了
  `isolation: "dev_unrestricted"` 的插件时，应用会对每个这样的 Worker 再弹一次本电脑模式的确认：停用期间
  这项授权处于暂停，界面查不到，所以照例询问。用户确认后照常启用；取消则这次不启用，授权保持暂停，
  下次启用时再问。trusted、Worker 授权页授过的权限和宿主权限不会再问。这个确认只在应用界面里出现，
  不经过界面的启用路径直接恢复暂停的授权。

启用之后出现 `PLUGIN_WORKER_POLICY_DENIED`、`PLUGIN_WORKER_PERMISSION_DENIED` 或
`PLUGIN_HOST_SERVICE_DENIED`，先核对授权（用户是不是撤销过，或覆盖安装清掉了运行档位授权），不要改代码。
只是要让改过的 Worker 代码生效时，覆盖安装新包。

### 升级、降级与重装

升级就是用新包再装一次，流程和首次安装相同：校验、解包并核对哈希、在一个事务里写注册表和授权，然后
插件停用。宿主在升级时不启动 Worker、不握手，也不比较新旧权限；每次升级都重走确认页。要知道的：

- **运行档位授权会清掉。** trusted 按这次确认页的勾选重新写入；本电脑模式的授权清空，要用户重新授予。
- **Worker 授权页授过的权限不动。** 用户在 Worker 授权页给某个 Worker 授的权限（如 `storage.blob`、
  `net.fetch`、`events.connect`），升级时宿主不清也不改。
- **可选权限以这次勾选为准。**
- **`publisher` 不能变。** 同一个 `plugin_id` 再次安装时，新包的 `publisher` 必须和本机记录的一字不差，
  安装人也不能换，否则报 `PLUGIN_PUBLISHER_CHANGED`。卸载后再装也一样，因为卸载会留下一条记录。要改
  `publisher` 就换一个 `plugin_id`。
- **不拦降级。** 低版本包照常安装。
- **同一版本号的包：** 可以覆盖安装。双击 `.seplugin` 打开的确认页发现已装的版本号和包里的一样时，
  会提示「将覆盖已安装的版本」，用户勾选确认后才能点「安装」或「安装并启用」。在能力中心的插件管理里选文件安装
  不做这个比较，直接覆盖。覆盖后和升级一样先是停用状态，插件数据保留。开发迭代时每次改动都把 `version`
  加上去最省事，用户也分得清新旧。
- 写注册表失败时，注册表和授权一起回滚，已解出的包目录也退回。不要靠删用户数据来绕过升级错误。

### 卸载

卸载对话框里有「保留数据」勾选项，默认是勾上的。不管勾不勾，都会关闭窗口、停掉 Worker、撤销授权、删除包内 Skill
和包目录。不保留数据时，另外删掉这个插件的凭据与 OAuth 会话、KV、Blob、数据目录，以及定时任务的状态、事件通道和
事件收件箱的记录；插件触发 Agent 的审计记录和 Worker 调用的审计记录不删。这时凭据（Keyring 里的值、OAuth 会话、
OAuth client secret）只要有一项删不掉，这次卸载就失败，报 `PLUGIN_UNINSTALL_FAILED`，可以重试，让用户再卸载一次。
内置插件不能卸载，只能停用（`PLUGIN_BUILTIN_NOT_REMOVABLE`）。卸载失败的码有 `PLUGIN_UNINSTALL_FAILED`、
`PLUGIN_WORKER_STOP_FAILED`、`PLUGIN_WORKER_REVOKE_FAILED`、`PLUGIN_SKILL_LIFECYCLE_FAILED`，能否重试看返回的
`retryable`。声明了 `runtime.ai` 的插件，停用或卸载时要先停掉它的 AI 运行时，停不掉报 `AI_RUNTIME_STOP_FAILED`；不保留
数据卸载时删不掉报 `AI_RUNTIME_UNINSTALL_FAILED`；两个都可以重试。保留数据卸载后，`publisher` 的比对仍然生效
（见上一小节）。

## 安装 Smoke

```text
打包（plugin_pack 成功）
→ 安装确认（来源/权限/网络/trusted worker）
→ 启用（装完默认停用）
→ 打开 Workspace
→ ready/KV/snapshot
→ files_dropped/blob（若声明）
→ 打开窗口 / 切布局 / 拖动 / 关闭（若声明 windows）
→ Agent 读取
→ Agent action + snapshot version
→ Worker 调用/cancel
→ runtime endpoint（若声明）
→ 撤权
→ 禁用/卸载
```

需要 Global Service 时，应先独立安装并启用兼容 `.seworker`，再验证 Plugin 依赖解析。

## 交付前检查

- 用 `plugin_pack` 把 `output_path` 指向临时文件跑一遍，确认没有结构化错误；
- 插件自己有测试时按插件作者选择的方式运行；平台不规定插件的测试框架；
- 安装后走一遍上面的安装 Smoke，并把实际观察到的 grant、错误码写进交付说明。

## 排障顺序

### 1. 安装失败

先分清是打包失败还是安装失败：`plugin_pack` 返回的码见上文「打包错误」。安装按下面的顺序检查，
前一步不过就不往下走：

| 顺序 | 检查 | 失败时的 Code |
| --- | --- | --- |
| 1 | 包文件可读、不超过 256 MiB | `PLUGIN_PACKAGE_UNREADABLE`、`PLUGIN_PACKAGE_TOO_LARGE` |
| 2 | 读出并校验包里的 `plugin.json`（字段、类型、词表声明、平台、封闭文件集），接着检查包内 Skill 是否合规 | `PLUGIN_MANIFEST_INVALID`、`PLUGIN_TYPE_INVALID`、`PLUGIN_I18N_INVALID`、`PLUGIN_PLATFORM_UNSUPPORTED`、`PLUGIN_PACKAGE_UNREADABLE`；Skill 不合规是 `PLUGIN_INSTALL_FAILED`（message 说明原因） |
| 3 | 读本机的插件注册表（查这个插件是否装过） | `PLUGIN_REGISTRY_FAILED`（和包无关，可以重试） |
| 4 | 清单没有 `signature`，而「设置 → 插件」里的「允许安装未签名插件」没开 | `PLUGIN_UNSIGNED_INSTALL_DISABLED` |
| 5 | 应用版本不低于 `minimum_app_version` | `PLUGIN_APP_VERSION_UNSUPPORTED` |
| 6 | 声明了 trusted Worker，用户在确认页勾了同意 | `PLUGIN_TRUSTED_WORKER_NOT_APPROVED` |
| 7 | `publisher` 和本机记录一致 | `PLUGIN_PUBLISHER_CHANGED` |
| 8 | 解包：条目数不超过 10 000，解压总量不超过 256 MiB，没有越界路径 | `PLUGIN_PACKAGE_TOO_LARGE`、`PLUGIN_PACKAGE_UNREADABLE` |
| 9 | 每个文件的哈希和 `files` 一致 | `PLUGIN_FILE_HASH_MISMATCH` |
| 10 | 图标文件合规，示例卡背景图合规 | `PLUGIN_ICON_INVALID`、`PLUGIN_STARTER_IMAGE_INVALID` |
| 11 | 插件名没有用保留名称 | `PLUGIN_MANIFEST_INVALID`（message 为 `plugin name uses a reserved name: …`） |
| 12 | 写注册表和授权 | `PLUGIN_INSTALL_FAILED` |

要点：

- `plugin_pack` 的产物都带签名，不会遇到第 4 步；只有手工压的 ZIP 才会。不要手工压包，也不要手改 `files`
  里的哈希，改完源码重新 `plugin_pack`。
- 打包通过后安装仍可能失败的有第 5、6、7、11 步，以及换了一台平台不同的机器。
- 本机创作者签名的包在安装时按开发者来源处理，不校验签名，所以拿到别的机器上也能装；
  `PLUGIN_SIGNATURE_INVALID` 只出现在官方签名的包上。
- `required_services` 缺失不拦安装，启用时才报 `PLUGIN_DEPENDENCY_BLOCKED`。
- `PLUGIN_SERVICE_RESOLUTION_FAILED`：包已经装上（停用状态），是装完之后宿主读取服务依赖信息时出错。先到
  已安装列表里确认插件在不在，不要反复重装。
- 第 5 步之后宿主还会核对确认页传来的可选权限勾选，不合法时报 `PLUGIN_MANIFEST_INVALID`（message 含
  `granted_optional_permissions`）。这是确认页和包对不上，不是清单写错；重新打开安装包再装一次。
- 含 `runtime.ai` 时另见第 9 节。

说明或名称「明明没超长」却报 `manifest field is invalid: description` / `display_name`，或
`PLUGIN_I18N_INVALID` 的 `description` / `display_name` / `label`：上限按 UTF-8 **字节**算，
不是字数。纯中文 `description` 最多约 66 字（200 字节），`display_name` 约 26 字（80 字节），
语言 `label` 约 13 字（40 字节）。每种语言都要单独检查，把中文版缩短即可；字段表见
`manifest.md`「名称与说明长度」。

### 2. 装上了但看不到入口，或 Agent 不认识这个插件

- 确认 `.seplugin` 实际安装成功，而非仅创建源码或只点了「安装到预览环境」；
- **先看状态是不是停用**：装完和升级完都是停用，要在已安装列表里启用（见上文「装完是停用状态」）；
- 状态是 `failed`：启用时随启用运行的 Worker 没起来，按第 6 节查；
- 启用了仍没有入口：检查清单的 `contributions`（Workspace、窗口、页面等）是否声明了入口；
- 示例卡不出现：卡只在新对话空白页显示，用户可能在设置里关掉了这个插件的卡；动态卡第一次打开时还没有缓存，
  再开一次空白页才显示；卡在但没有背景，是图片展示时没通过检查（宿主不提示），按 `manifest.md` 的 starter_cards 核对；
- Agent 看不到：包内 Skill 只在插件启用期间生效，Agent 侧的绑定规则见 `agent-interactions.md`；
- 不要把“插件市场空状态”误认为“已安装列表”。

### 3. Workspace 空白或崩溃

- 检查 `index.html`、脚本和样式均在 `files`；
- 检查 CSP 禁止的网络、eval、inline 行为；
- 确认等待 `ready()`；
- 查看 iframe crash report；
- 不要用原生子 WebView 绕过；
- 保留错误面板，不要因一次 crash 自动关闭整个 Workspace。

### 3b. 窗口打不开或外观不对

- 安装拒绝 `PLUGIN_MANIFEST_INVALID` 且 message 提到 `contributions.windows` / `ui.window`：按
  `windows-surfaces.md` 第 9 节逐条核对（缺 `ui.window`、透明不是 `chrome: "none"`、尺寸越界、
  布局超出 `min_size`/`max_size`、权限没有对应窗口、同一 workspace 里 `launch` 的 `window` 与 `panel` 冲突等）；
- 装好后找不到面板，点插件入口直接弹出窗口：这个 workspace 被普通单实例窗口
  引用，窗口成了入口窗口，workspace 不再有面板。要面板就给窗口加 `launch: "panel"` 重新打包，见
  `windows-surfaces.md` 2.1；
- 点插件入口没有任何反应：有入口窗口的插件开窗失败时不会退回面板，宿主只记警告。先看 `ui.window` 是不是
  被声明成了可选、而用户没授予（改成 `optional: false`），再看是不是达到了窗口上限；
- Agent 调 `plugin_workspace` 的 `open` 没有报错，界面却没出来：目标 workspace 有入口窗口，开窗必须由用户点击，
  宿主只记日志。请用户自己从插件入口打开；
- 窗口没有随应用启动打开：这由用户选的「常驻 / 手动」决定，默认是手动，插件改不了；只有入口窗口会随启动
  打开；用户本次运行里手动关过的，要到下次启动才再开。见 `windows-surfaces.md` 2.2；
- 信息条菜单里的「打开窗口」项不见了，或整个信息条项不显示：宿主不显示会开窗的菜单项，见
  `windows-surfaces.md` 6.2；
- `PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED`：`open` / `focus` 不在点击等用户手势内；
- `PLUGIN_WINDOW_PERMISSION_DENIED`：用户关闭了 `ui.window`，或请求的敏感能力未授予；
- `PLUGIN_WINDOW_LIMIT_REACHED`：达到窗口上限（每个插件同时 4 个，所有插件合计 12 个），关掉不用的窗口再开，
  不要循环重试。`single_instance` 窗口已打开时再次 `open` 不报错，返回已有的那个窗口；
- 透明窗口变成实色、不置顶或仍显示任务栏项：用户在安装确认页取消了对应可选权限（这几项默认勾选）或事后
  撤销了，或平台不支持；
  以 `window.capabilities()` 为准降级，这不是故障；
- 无边框窗口拖不动：检查 `data-se-drag-region` 是否在可见元素上、按钮是否加了
  `data-se-no-drag`；
- 窗口里调用 `agent.*` 被拒：窗口只放开 `agent.lite.*`、`agent.trigger` 与 `account.*`（仍需对应
  权限），`agent.context`、`agent.events`、`agent.capture` 和带截图发起仍被拒，这部分交互放回侧栏面板；
  各界面对照见 `windows-surfaces.md` 13.5。窗口里发起对话报 `PLUGIN_AGENT_LITE_UNAVAILABLE` 见下文 5c。
- 小窗左上角有个甩不掉的图钉角标：插件申请并获授了 `ui.window.position`，这是宿主常驻标记。
  只想固定在某个角就去掉这项权限，改用 `remember_bounds: false` + 预设 `position`；
- 右键没反应、也打不开 DevTools：宿主不提供原生菜单，按 `windows-surfaces.md` 11.1 自绘；
- 切布局后下次打开窗口变大或位置偏了：`remember_bounds` 记下了展开状态，见 `windows-surfaces.md` 11.2；
- 展开菜单时闪一下、角色旁边多出底色：没等视口变宽就显示，或展开区域有背景色，见 11.1。

### 4. 文件拖放无事件

- 检查对应 `workspaces[].drops` 是否存在且三项必填；
- 检查清单里是否申请了 `storage.blob` 并已获授（界面用的写 `worker: "host"` 即可，见 `manifest.md`
  「requested_permissions」）；
- 检查扩展名是否为不带点的小写值、数量和单文件字节数是否在声明范围；
- 任一文件不合规会整批拒绝；不要把没有 `host.files_dropped` 解释为部分成功；
- 插件只消费 `PluginWorkspaceBlobRef`，不得要求 Host 或用户提供 OS 路径。
- 读取用 `ref.src`（`__blob/{id}`）做 `fetch` / `<img>`；不存在
  `storage.blob.get`、`storage.blob.text`、`storage.getBlob`。
- iframe 是 opaque origin（`sandbox` 不含 `allow-same-origin`），里面的 `fetch` 一律是跨源请求
  （`Origin: null`），受 CSP 约束。`fetch(ref.src)` 能读，是因为 `connect-src 'self'` 放行插件
  资产端口本身、且资产响应带 `Access-Control-Allow-Origin: *`；不要加 `credentials: "include"`。
  其他地址都会被 `connect-src` 拦下，联网走 Bridge `net.fetch` 或 Worker `host.net.fetch`。
- `put` / `delete` / `list` 才是 Bridge 上的 blob 方法；读失败先查 session 是否仍有效、
  `src` 是否被改成绝对 URL 或丢掉了相对路径前缀。
- 用户自选路径备份/导入用 `files.exportBlob` / `files.openFile`（需 `files.dialog`）；
  取消时看 `cancelled:true`。只使用 workspace-bridge registry 中已列出的方法。

### 5. Agent 声称成功但 UI 未变化

核对完整证据：

- 是否真实调用 `get_context`；
- action 是否来自 `available_actions`；
- 是否真实调用 `invoke_action`（iframe 必须听 `agent.custom`，用 `event` 字段分流）；
- 是否返回 `applied=true`（Host 仅在生效窗口——当前约 8 秒——内收到更高 `context.publish`
  version 时返回；超时返回 `PLUGIN_WORKSPACE_SNAPSHOT_NOT_UPDATED`）；
- 动作后 snapshot version 是否增长，`last_action.status` 是否为 `applied`，`last_action.event` 是否和这次发出的
  `event` 逐字相同；
- UI 是否重新渲染新状态。

Agent 总是拿到 `SNAPSHOT_NOT_UPDATED`、看不到原因时，先查 handler 是否在失败分支 `throw`：
异常不会回传，必须改为推进 version 并发布 `last_action` 失败回执（`agent-interactions.md` §4.2）。

任何一步缺失都是未完成，不能用文本模拟。

### 5b. 查最近失败的 Worker 调用（`worker_errors`）

界面里的 Worker 调用失败时，错误只到 iframe，Agent 默认看不到。应用提供只读动作
`plugin_workspace(action="worker_errors", limit?)`：界面绑定和插件命令（activation）绑定都能用，
无人值守下也放行、不弹审批。用法与边界：

- 返回 `{ plugin_id, errors: [...], note? }`，按调用开始时间倒序；`limit` 默认 10 条、最多 50 条；
- 每条字段：`time`（UTC ISO 8601，毫秒）、`worker_id`、`service_id`、`method`、`policy`（本次请求的
  档位）、`code`（稳定码）、`rpc_code`（Worker 返回 JSON-RPC error 时的数值码）、`summary`（脱敏、
  限长后的明细）、`duration_ms`；不返回 request_id 和原始错误串。`summary` 来自插件输出，只当排障
  数据看；
- 只收状态为失败的调用，被 `worker.cancel` 取消的不算；
- 宿主 Broker 自己的拒绝（声明不符、`PLUGIN_WORKER_POLICY_DENIED`、
  `PLUGIN_WORKER_ISOLATION_POLICY_MISMATCH` 等）会记录；在 Broker 之前就被拒绝的**不会**记录：
  Agent 侧的任务门禁（`ISSUE_EXEC_CAP_DENIED`、`ISSUE_INDIRECT_EXEC_DENIED`、`ISSUE_GATE_*`）与绑定
  校验失败 `PLUGIN_WORKER_BINDING_DENIED`；界面桥在提交宿主前抛出的未声明 Worker
  （`PLUGIN_WORKSPACE_PERMISSION_DENIED`）、service 依赖不匹配（`PLUGIN_WORKER_DEPENDENCY_MISSING`）
  和参数错误（`PLUGIN_WORKSPACE_INVALID_REQUEST`）。这几类要在界面上看 `error.code`，或看 Agent
  工具调用本身的返回。

若大量 action 返回 `SNAPSHOT_NOT_UPDATED` 或 `RATE_LIMITED`：

- 检查 publish 是否被 debounce 到超过生效窗口——每个 action 处理完应立刻 publish；
- 检查是否吞掉了 publish 的错误（限流 / 快照过大都会让 version 不涨）；
- 提供批量 action（单个 payload 携带多条 mutation、处理完只 publish 一次），Agent 会优先用它。
  `RATE_LIMITED` 的 `details.scope` 区分是 `publish`（写侧）还是 `read`（Agent 读快照过频）。

### 5c. Agent Lite 与账号接口

规则见 `sdk-reference.md` 第 10 节、`agent-interactions.md` 第 9 节。按症状查：

- `PLUGIN_WORKSPACE_PERMISSION_DENIED`：清单没申请或用户没授予对应权限（四项都要以
  `worker: "host"` 声明，见 `manifest.md`「requested_permissions」）；在编辑器、标题栏、信息条或创作
  模式预览里调用；或 `agent.lite.threads.get` 读了不是本插件建的对话。不要重试。
- 后台 Worker 里调不到：Worker 没有发起对话或读账号的 Host 调用，这些只能在打开着的界面里做。
- `PLUGIN_AGENT_LITE_UNAVAILABLE`：独立窗口或悬浮窗里调用 `agent.lite.*`、`agent.trigger` 或 `account.*`，而主窗口
  不可用（`account.*` 这时也是这个码，不是 `status: "unavailable"`），可以重试，先提示用户打开主窗口。
  同一个码还有两种成因，看 `details.reason`：`model_catalog_unavailable`（模型目录还没就绪，稍后重试）、
  `account_switched`（发起后用户登出或切换了账号，**不要自动重发**）。完整表见 `sdk-reference.md` 10.7。
- `send` / `agent.trigger` 迟迟不返回：要等宿主受理，最长约 90 秒（独立窗口、悬浮窗里是 95 秒）。显示
  「发送中」，不要自己设更短的超时后重发，重发会多发一轮。
- `send` 返回了却一直没有结果：看返回的 `queued`。为 `true` 表示目标对话正在跑，这一轮在排队；
  对话停在 `phase: "waiting"` 时是在等用户审批或回答，插件不能代批，可以提示用户去对话里处理
  （让用户点按钮触发 `agent.lite.reveal`）。排队只在内存里，应用重启就丢。
- 界面关掉后再打开，之前那一轮的事件收不到：事件只发给发起的那个界面实例。用
  `agent.lite.threads.list` 看 `running`，用 `agent.lite.threads.get` 补读回复。
- `phase: "failed"` 的 `code` 总是 `PLUGIN_WORKSPACE_REQUEST_FAILED`，不带上游原因；在界面上提示失败，
  详细原因让用户在对话里看。
- `PLUGIN_AGENT_LITE_REJECTED`：按 `error.details.reason` 提示用户，不要紧密循环重发。
- 余额、用量显示成 0 或 `NaN`：没先判 `status`（`unavailable` 时其余字段都是 `null`，应显示为
  「暂无数据」），或把金额字符串转成了浮点数。金额原样显示或用十进制库计算。
- `agent.trigger` 不报忙：对话忙时排队，`sent: true` 表示已受理或已排队，不要写「忙就重试」的逻辑。

### 6. Worker 不 ready

- stdout 是否只有 NDJSON；
- initialize request ID 和身份是否原样回显；
- 协议版本和方法是否匹配 registry；
- entrypoint 与平台是否正确；
- sandbox 是否 fail closed；
- stderr 是否有依赖缺失；
- 帧大小、内存和 CPU 是否合理（清单里的 `max_inflight` 目前只做校验，运行时不按它限制并发）。

### 7. Permission denied

比较：

```text
manifest request
user grant
distribution policy
active session
```

再区分界面授权与 Worker 授权：Workspace 作用域权限按 workspace 授给界面，不看 `worker` 字段；
`net.fetch`、`net.local`、`system.metrics.read` 只有以 `worker: "host"` 声明时界面才能用；Worker
自己用的权限按 Worker id 单独授予，界面拿到的授权不会带给 Worker。再确认调用用的 `worker_id` 是清单里
声明的那个、界面会话没有失效（`PLUGIN_WORKSPACE_SESSION_EXPIRED` 时要重开界面）；不要把授权失败当临时
网络错误无限重试。

授予了本电脑模式仍然调不通 Worker：看 `error.code`（或按前缀看错误串，宿主在码后附 `:明细`，
写明 Worker 声明的 `isolation` 和本次请求的档位）。`PLUGIN_WORKER_ISOLATION_POLICY_MISMATCH` 表示
本次按错误的档位请求了（通常是本电脑模式 Worker 被显式按 `sandbox` 调用），改调用代码即可，重新授权
没用。按路径查：

- 界面 `worker.invoke` / `invokeCancelable` 直接调插件自己的 Worker（目标为 `{ worker_id }`、不带
  `service_id`）：第 4 个参数不传 `policy`，或显式传 `{ policy: "unrestricted" }`；显式传了
  `sandbox` 才会 MISMATCH（`sdk-reference.md` 3.1）。带 `service_id` 的调用走 Global Worker Service，不比对调用方
  Worker 的 `isolation`，缺省按 `sandbox` 请求，不需要也不要传 `policy`；
- Agent `plugin_worker`：省略 `policy` 由宿主按 manifest 推导，不会因此 MISMATCH；显式传了 `sandbox` 才会。

只有 `PLUGIN_WORKER_POLICY_DENIED` 才是授权确实缺失（安装或升级会清空授权）。宿主先校验授权再
比对 `isolation`，所以对普通 Worker 请求 `unrestricted` 得到的是 POLICY_DENIED 而不是 MISMATCH。

### 8. Service missing/conflict

实际会看到的码：

| 什么时候 | Code | 原因 |
| --- | --- | --- |
| 启用插件 | `PLUGIN_DEPENDENCY_BLOCKED` | 必需的服务没装、装的版本都不满足版本要求，或装了但没启用 |
| 界面带 `service_id` 调用 | `PLUGIN_WORKER_DEPENDENCY_MISSING` | `required_services` 里没有把这个服务声明给这次调用的 Worker（见 `worker-security.md`「服务依赖」） |
| Agent 带 `service_id` 调用 | `PLUGIN_WORKER_SERVICE_NOT_DECLARED` | 原因同上一行。界面调用在界面一侧就被上一行的码拦下，到不了这里 |
| 界面、Agent 或 Worker 调服务 | `GLOBAL_WORKER_DEPENDENCY_MISSING` | 服务没装、没启用或版本不满足；Worker 里调 `host.service.invoke` 而服务没登记给本 Worker 时也是它；服务 5 分钟内崩溃满 3 次被隔离以后也是它（隔离不会自己恢复，要用户重新启用服务）；服务清单的 `version` 和 `api_version` 主版本号不一致时也是它 |
| 同上 | `PLUGIN_SERVICE_POLICY_NOT_GRANTED`、`PLUGIN_SERVICE_POLICY_EXCEEDS_DECLARED` | 服务声明了 `unrestricted` 而用户没给「这个 Worker + 这个服务」授权（在「能力中心 › 插件」这个插件的详情里「本电脑模式服务」一栏授，重装、升级插件后要重新授）；调用传的档位高于服务声明的档位（见 `sdk-reference.md` 3.1） |
| 同上 | `GLOBAL_WORKER_METHOD_NOT_DECLARED`、`GLOBAL_WORKER_METHOD_NOT_DECLARED_BY_RUNTIME` | 服务清单没声明这个方法；服务握手时没报这个方法 |

安装时缺服务不报错。服务协议码表里登记的 `SERVICE_NOT_FOUND`、`SERVICE_VERSION_UNSATISFIED`、
`SERVICE_SINGLETON_CONFLICT` 当前宿主不会返回，不要按它们写分支；singleton 冲突只在用户启用服务时报给能力中心，
插件碰不到。Worker 里收到的是 `-32010` 错误，`message` 以这些码开头。检查：

- `required_services` 里的 `service_id` 和版本要求是否写对；
- service 是否已独立安装和启用；
- 已装服务的版本是否满足版本要求；
- 服务清单的 `version` 和 `api_version` 主版本号是否相同：不同时，必需依赖在启用插件时报 `PLUGIN_DEPENDENCY_BLOCKED`
  （message 说的却是「已安装但未启用」），可选依赖在调用时报 `GLOBAL_WORKER_DEPENDENCY_MISSING`；
- Plugin 不得自行下载安装服务。

安装服务包本身的报错（`GLOBAL_WORKER_INVALID_MANIFEST`、`GLOBAL_WORKER_SIGNATURE_REQUIRED` 等）和服务进程的运行规则，
见 `worker-security.md`「服务包的格式」「服务进程怎么运行」。

### 9. AI Runtime 安装或调用失败

- 先确认安装来源：只接受 Official 与 debug 构建的 Developer；第三方 Publisher 一律拒装，
  这不是配置问题，不要尝试绕过；
- `ai_runtime` 与 `runtime.ai` 必须同时出现；
- 确认 `runtime.ai`、trusted worker 及其权限已在安装页由用户明确批准；
- `source.revision` 必须为完整 commit SHA，packages 必须 `==` 锁版本；
- `python.requirements` 与 `extras` 不得共存；非 torch 项目不要声明 `torch_backend`；
- 检查 companion resource/hash、model files、hardware/headroom 与 endpoint request key；
- 额外 fields 会被丢弃，缺少必需 confirmation 会拒绝，blob/json/text 响应约束不可混用；
- 不要绕过 Host 直接启动 companion，也不要在本 Skill 中补 Gateway/Python 工具。

### 10. 频繁崩溃或 quarantine

- `PLUGIN_WORKER_QUARANTINED:<stderr>` 冒号后就是最后一次退出的 stderr 尾部，先按它修；
- 预算口径：同一 `plugin_id@version:worker_id` 5 分钟内退出 3 次；握手被拒
  （`HANDSHAKE_INVALID`）、health 非法、stdout 非 JSON 帧都算"退出"，超时不算；
- 隔离期间每来一次调用，宿主都会再记一次退出：一直有调用就一直不恢复，要连续 5 分钟没有任何调用才自动解除；
- 修复后**覆盖安装**一次即清零预算并恢复拉起；不要等窗口滚过，也不要因为新包仍报 QUARANTINED
  就回头怀疑握手。停用再启用也会清零预算（授权在停用期间只是暂停，见上文「停用只暂停授权」）；
- 查看脱敏生命周期与调用审计；检查 deadline/cancel 后是否继续输出；清理临时资源；
- 禁止自动无限重启。

### 10b. 一次调用超时后整组调用都失败 / 报 `PLUGIN_WORKER_UNRESPONSIVE`

典型症状：某个 operation 报 TIMEOUT 或 UNRESPONSIVE，之后同一 Worker 的其他调用要么排队
很久后才返回，要么全部"未测 / 报告不可用"。这是 Worker **主线程被冻死**，与握手、预算无关：

- 第一嫌疑是 `child_process`：沙箱 Node 已通过 Permission Model 让它同步抛
  `ERR_ACCESS_DENIED`，但**不要**再写任何 `spawn/exec/execSync/fork`——这类能力改写为纯
  代码、走 Global Service，或访问用户自行运行的本机 HTTP 服务（companion 仅 Official 来源
  可用）。没被 Node 层拦下的进程创建在 AppContainer 里会让 `CreateProcessW` 永不返回，整个
  Worker 冻死，能力探测里一项挂死就会拖死全组；
- 其次查主线程上的 `*Sync` 大文件读写、无界循环、同步等待 Promise（`Atomics.wait`）；
- 探测/负面测试要把"被拒绝"写成 `try { … } catch (error) { error.code === "ERR_ACCESS_DENIED" }`，
  并给每一项独立的短超时——不能让一项挂死拖垮整份报告；
- 出现 UNRESPONSIVE 时宿主已终止进程，下一次调用会重拉；不需要手动 cancel。

### 11. 升级、降级、重装出问题

升级按首次安装的同一套检查走，错误码按第 1 节查；升级特有的行为（装完停用、运行档位授权被清、
`publisher` 不能变、不拦降级）见上文「升级、降级与重装」。常见症状：

- 升级后入口没了、Agent 不认识插件：升级完是停用状态，重新启用；
- 升级后 Worker 报 `PLUGIN_WORKER_POLICY_DENIED`：运行档位授权被清，让用户重新授予；
- `PLUGIN_PUBLISHER_CHANGED`：新包的 `publisher` 和已装（或卸载前）的不一样，改回原值，或换 `plugin_id`；
- 不要删除用户数据规避升级错误。

### 12. 预览里的表现和安装后不一样

规则见上文「创作模式预览」。按症状查：

- **调用被拒，装好后正常**：界面一侧 `error.code` 是 `PLUGIN_WORKSPACE_PERMISSION_DENIED`（message 不固定），
  或 Worker 一侧错误串以 `PLUGIN_WORKER_PERMISSION_DENIED:unavailable in studio preview` 开头。原因是这项能力不在预览支持名单里
  （凭据、Global Worker Service、文件、`runtime.ai`、窗口、Agent Lite 与账号接口等），或清单没声明它。先对照名单和清单，
  确实是预览不支持的就装好再测，不要为了预览改权限声明。
- **本电脑模式 Worker 报 `PLUGIN_WORKER_POLICY_DENIED`**：启动预览时没有勾选它。停止后重新预览并
  勾选；安装后插件详情里的授权对预览不起作用。
- **数据不见了**：停止预览、重新预览、换工程目录、撤销授权、关闭创作模式或切换账号都会清掉预览的 KV、Blob 和数据目录；
  预览也读不到已安装同 id 插件的数据。预览里只放能重建的测试数据。
- **会话突然过期**：`PLUGIN_WORKSPACE_SESSION_EXPIRED` 出现在闲置 1 到 2 小时之后，或从开始预览起
  满 12 小时。只能重新预览，而重新预览会清掉测试数据。
- **收不到事件**：`triggers[]` 不运行，`event_channels[]` 不连接，Agent 也不会给预览插件发事件，三者
  都不报错。后台任务和事件监听装好后再测。
- **插件 id 不对**：预览里 `ready()` 返回的 `plugin_id` 是宿主保留的预览 id。不要拿 `plugin_id` 和
  写死的值比较，也不要把它拼进需要长期保存的 key。

## 常见稳定错误

两套命名分属两个方向，不要混看：`WORKER_*` 是 Worker 进程**自己**在 JSON-RPC `error`
里返回的 Worker 协议数值错误名，到界面侧
会被 Host 包成 `PLUGIN_WORKER_REMOTE_ERROR:<code>:<message>:<data>`；`PLUGIN_WORKER_*`
是 **Host** 判定的稳定字符串码，原样到达界面。Agent 用 `plugin_worker` 调用时拿到的不是这串原文，
而是脱敏、限长的摘要（见 `agent-interactions.md` 10.3）。

### 能不能重试：先看 code，不要只看 `retryable`

`error.retryable` 是宿主在各条通道上各自填的，同一类问题在不同通道上的值不一样：

| 通道 | `retryable` 的实际情况 |
| --- | --- |
| 界面调 Worker 或全局服务（`worker.invoke`） | **一律是 `false`**，包括 `PLUGIN_WORKER_TIMEOUT`、`PLUGIN_WORKER_CANCELLED`、`PLUGIN_WORKER_EXITED` 这些再调一次可能就好的 |
| Worker 调宿主（`host.*`） | 错误里**没有这个字段**，只有 `code: -32010` 和 `message`（`码` 或 `码:说明`） |
| 界面调其余 SDK 方法 | 有这个字段，大多数码是 `false`；各册的错误码表里写了「可重试」的才是 `true` |
| 安装、启用、停用、卸载 | 有这个字段，显示在宿主自己的界面上，插件代码收不到 |

所以 Worker 调用失败后要不要重试，按码判断：

- 可以有限次再调：`PLUGIN_WORKER_TIMEOUT`（Worker 只是慢，进程还在）、`PLUGIN_WORKER_CANCELLED`、`PLUGIN_WORKER_EXITED`、
  `PLUGIN_WORKER_IO`（后三种下一次调用会重新拉起进程）。5 分钟内退出满 3 次会被隔离，不要循环重试。
- 重试没有用，要改代码或清单、或者让用户去授权：声明类（`*_NOT_DECLARED`、`PLUGIN_WORKER_HOST_ONLY_METHOD`）、授权和档位类
  （`*_DENIED`、`*_MISMATCH`、`*_NOT_GRANTED`）、握手和帧格式类（`HANDSHAKE_INVALID`、`INVALID_RESPONSE`、`FRAME_TOO_LARGE`）、
  `PLUGIN_WORKER_UNRESPONSIVE`、`PLUGIN_WORKER_QUARANTINED`。
- `PLUGIN_AGENT_LITE_UNAVAILABLE` 只有「主窗口不可用」这一种是 `retryable: true`；`details.reason` 为
  `model_catalog_unavailable` 或 `account_switched` 时是 `false`，前一种仍然可以过一会儿再试，后一种不要重发。

### 这张表没列的码去哪查

下面的表只收最常见的。别的码按开头找对应的分册：

| 码的开头 | 在哪里 |
| --- | --- |
| `PLUGIN_WORKSPACE_*`、`PLUGIN_EXTERNAL_OPEN_FAILED`、`PLUGIN_CAPTURE_FAILED` | `storage-files.md` 第 7 节 |
| `PLUGIN_WINDOW_*` | `windows-surfaces.md` 8.6 |
| `PLUGIN_SURFACE_MESSAGE_*` | `windows-surfaces.md` 13.3 |
| `PLUGIN_EDITOR_*` | `windows-surfaces.md` 第 7 节 |
| `PLUGIN_AGENT_LITE_*` | `sdk-reference.md` 10.7 |
| `PLUGIN_HOST_NET_*`、`PLUGIN_HOST_SERVICE_*`、`PLUGIN_WORKER_NET_*` | `network-host-services.md` 第 2.1、3 节 |
| `PLUGIN_SCHEDULE_*` | `background-events.md` 第 2 节 |
| `PLUGIN_EVENT_*`（只出现在宿主日志里） | `background-events.md` 第 3 节 |
| `PLUGIN_CREDENTIAL_*`、`PLUGIN_OAUTH_*` | `background-events.md` 第 4 节 |
| `PLUGIN_WORKER_KV_*`、`PLUGIN_WORKER_BLOB_*`、`PLUGIN_WORKER_CONTEXT_UNAVAILABLE`、`PLUGIN_WORKER_PARAM_REQUIRED` 等 Worker 调宿主时的码 | `worker-security.md`「Host Broker 调用」及其后几小节 |
| `GLOBAL_WORKER_*` | 本册第 8 条；`worker-security.md`「服务包的格式」 |
| `STUDIO_*` | 本册「创作模式预览」 |
| 打包、安装、启用、卸载时的码 | 本册「打包错误」「启用失败」「卸载」和排障顺序第 1 条 |

### 常见码

| Code | 含义 |
| --- | --- |
| `WORKER_PARSE_ERROR`（-32700） | Worker 判定收到的帧不是合法 JSON；不可重试 |
| `WORKER_INVALID_REQUEST`（-32600） | Worker 判定帧不合法；到 UI 是 `PLUGIN_WORKER_REMOTE_ERROR:-32600:...` |
| `WORKER_METHOD_NOT_FOUND`（-32601） | Worker 未实现声明的方法；手写 Worker 回 `-32601` 时到 UI 是 `PLUGIN_WORKER_REMOTE_ERROR:-32601:...`。官方 Node SDK 回的是 `-32000`，message 以 `WORKER_METHOD_NOT_FOUND:` 开头。方法没写进握手 `methods` 时请求到不了 Worker，Host 直接返回 `PLUGIN_WORKER_METHOD_NOT_DECLARED` |
| `WORKER_INVALID_PARAMS`（-32602） | Worker 判定 `params` 不合法（缺字段、类型不对）；不可重试，修调用方传的 `input` |
| `WORKER_INTERNAL_ERROR`（-32603） | Worker 内部出错；可重试，有限次重试仍失败就看 Worker 自己的日志 |
| `WORKER_PERMISSION_DENIED`（-32001） | Worker 自查无权限 |
| `WORKER_DEADLINE_EXCEEDED`（-32002） | Worker 自己判定超过 deadline 而放弃；可重试。与 Host 判定的 `PLUGIN_WORKER_TIMEOUT` 是两回事 |
| `WORKER_CANCELLED`（-32003） | Worker 自己报告本次调用已取消；可重试。UI 调 `worker.cancel` 收到的是 Host 的 `PLUGIN_WORKER_CANCELLED`，不是它 |
| `WORKER_PAYLOAD_TOO_LARGE`（-32004） | Worker 判定 payload 超限 |
| `WORKER_SERVICE_UNAVAILABLE`（-32005） | Worker 依赖的服务暂时不可用；可重试，稍后再调 |
| `PLUGIN_WORKER_BINDING_INVALID` | 调用方说的「插件 + 版本 + Worker」在本机对不上：插件没启用、已启用的不是这个版本，或清单里没有这个 Worker id。先确认插件已启用，再核对调用里带的版本号和 Worker id |
| `PLUGIN_WORKER_METHOD_NOT_DECLARED` | UI 调的 operation 不在握手 `methods` 里；Host 拒绝，不会到 Worker |
| `PLUGIN_WORKER_HOST_ONLY_METHOD` | 界面或 Agent 调了清单 `host_only_methods` 里的方法；这些方法只有宿主能调（`worker-security.md`「接收 Agent 事件」） |
| `PLUGIN_WORKER_RUNTIME_UNSUPPORTED` | Worker 入口的扩展名宿主不认识（只认 `.py`、`.js`、`.mjs`、`.exe` 和不带 `.` 的路径）；进程没有被拉起，不计入崩溃预算 |
| `PLUGIN_WORKER_POLICY_DENIED` | 用户未授予所请求的运行档位（`trusted` / `unrestricted`）。这个才是「用户还没授予」，应引导用户到插件详情授予；与下一行的 MISMATCH 不同 |
| `PLUGIN_WORKER_ISOLATION_POLICY_MISMATCH` | 调用请求的档位与 Worker 声明的 `isolation` 对不上；Host 直接拒绝，Worker 进程不会被拉起。宿主在码后附 `:明细`（声明的 `isolation` 与请求的档位），按 `error.code` 或前缀判断，不要整串相等比较。最常见原因是本电脑模式 Worker 被显式按 `sandbox` 请求（界面的 `worker.invoke` 或 Agent 的 `plugin_worker` 传了 `policy: "sandbox"`）。它不是授权问题，让用户重新授权、停用再启用插件都没用；修法是改调用代码（见 `sdk-reference.md` 3.1、`worker-security.md`「三档策略」） |
| `PLUGIN_WORKER_EXITED:<stderr>` | Worker 在应答前退出；冒号后是它自己的 stderr 尾部 |
| `PLUGIN_WORKER_HANDSHAKE_INVALID:<field>` | initialize 应答缺字段/身份不符，冒号后为字段名 |
| `PLUGIN_WORKER_HEALTH_INVALID:<status>` | health 的 status 不是 `ready`/`degraded` |
| `PLUGIN_WORKER_INVALID_RESPONSE` | stdout 出现非 JSON 行（banner / print / 进度条）或帧不是合法 response。非 JSON 行、应答帧多了未知顶层字段或缺 `id`，进程被终止并计入崩溃预算；`result` 和 `error` 都没有或两者都有，只有本次调用失败，进程保留 |
| `PLUGIN_WORKER_INVALID_REQUEST` | Worker 发给 Host 的请求帧不合法；进程被终止 |
| `PLUGIN_WORKER_RESPONSE_MISMATCH` | 应答的 `jsonrpc` 不是 `"2.0"`；进程被终止 |
| `PLUGIN_WORKER_FRAME_TOO_LARGE` | 单帧（一行）超过 32 MiB；Worker 写出超限行时只有本次调用失败、进程保留。大数据存成 Blob，用 `host.blob.read` 分块读 |
| `PLUGIN_WORKER_PERMISSION_DENIED` | Worker 调用的 Host 方法（如 `host.net.fetch`）没有对应 grant；以 JSON-RPC error `-32010` 到达 Worker。`host.blob.read` / `host.blob.delete` 报它时，是该 Worker 没有按 Worker id 声明或未获授 `storage.blob`（安装时不会自动授给 Worker，要用户在 Worker 授权页授予）。`host.agent.context.get` 在用户授过之后仍报它时，看 Worker 授权页有没有标「需重新确认」：宿主升级前给的授权要重新授予（见 `worker-security.md`「读 Agent 绑定的界面快照」） |
| `PLUGIN_WORKER_HOST_METHOD_NOT_ALLOWED` | Worker 调了不存在的 `host.*` 方法（先查拼写）；全局服务里调 `host.service.invoke` 也是它 |
| `PLUGIN_WORKER_PARAM_REQUIRED:<参数名>` | Worker 调 `host.*` 时缺必填参数，冒号后是参数名。`host.schedule.*` 缺参数报的是另一个码 `PLUGIN_SCHEDULE_PARAM_REQUIRED:<参数名>` |
| `PLUGIN_WORKER_HOST_CALL_NOT_AVAILABLE` | Worker 在处理 `worker.initialize`、`worker.health` 时调了 `host.*`；宿主调用只能在处理 `worker.invoke` 期间发 |
| `PLUGIN_WORKER_GRANT_INVALID`、`PLUGIN_WORKER_PERMISSION_NOT_DECLARED`、`PLUGIN_WORKER_SCOPE_EXCEEDS_DECLARATION` | 用户在 Worker 授权页点授予时报，插件代码收不到：该权限不能授给 Worker（清单把界面用的权限写在了 Worker id 下）；清单没为这个 Worker 声明该权限；授予的范围超出了清单声明的 `scope`。修清单，见 `manifest.md` 的 requested_permissions |
| `PLUGIN_WORKER_IO:<os error>` | stdin/stdout 管道读写失败；进程被终止 |
| `PLUGIN_WORKER_TIMEOUT` | 调用超时，但随后的 3s `worker.health` 有应答：Worker 只是慢，进程保留，迟到应答被丢弃 |
| `PLUGIN_WORKER_UNRESPONSIVE` | 调用超时且 `worker.health` 也无应答：事件循环冻死（同步阻塞、死循环）。Host 终止进程，下次调用按崩溃计预算并重拉。先查主线程上的 `*Sync` / 长计算，不要调大 `timeout_ms` |
| `PLUGIN_WORKER_CANCELLED` | UI 调了 `worker.cancel`；Host 终止进程，下次调用重新拉起。UI 侧 `error.code` 就是这个值 |
| `PLUGIN_WORKER_FAILED` | 兜底码：Host 拿到的不是稳定码文本（OS 原文等）；`error.message` 里是原文。看到它先看 message，再看宿主日志 |
| `PLUGIN_WORKSPACE_BRIDGE_TIMEOUT` | bridge 层 deadline 到期（默认 30s、`worker.invoke` 按 `timeout_ms` + 5s（没传时 30s + 5s）、`agent.lite.send` 和 `agent.trigger` 100s、`runtime.*` 15 分钟）。它在 Host 的 TIMEOUT / UNRESPONSIVE 之外多一层，正常不该先于宿主到期；出现时先核对 `timeout_ms` 是否传对。SDK 另有客户端兜底计时（宿主 deadline 再加 5s），宿主始终不应答时也以此码结束，message 为 `Bridge request timed out: the host never answered` |
| `PLUGIN_WORKER_REMOTE_ERROR:<code>:<message>:<data>` | Worker 返回了 JSON-RPC error，到界面侧原样透传 |
| `PLUGIN_WORKER_QUARANTINED:<stderr>` | 同一 Worker 5 分钟内退出满 3 次；冒号后是最后一次退出的 stderr 尾部。Host 不再重拉，直到连续 5 分钟没有调用（隔离期间每次调用都会再记一次退出），或插件被停用、重装（这会清零计数）。开发迭代时改完 Worker 代码覆盖安装新包再测 |
| `PLUGIN_WORKER_FILE_TOKEN_EXPIRED` | 文件 token 过期 |
| `PLUGIN_CREDENTIAL_ORIGIN_DENIED` | 带 `credential_refs` 的请求目标不是 https，或不在该凭据的 `allowed_origins` 内 |
| `PLUGIN_HOST_SERVICE_DENIED` | Surface `services.invoke` / `net.fetch` 被拒：插件未启用、Manifest 未以 `worker: "host"` 声明对应权限，或用户未授予该 host grant。非 retryable，展示启用/授权指引 |
| `PLUGIN_HOST_NET_DENIED` | Surface `net.fetch` 或 Worker `host.net.fetch` 拒绝非 http/https URL；只允许 `http://` 与 `https://` |
| `PLUGIN_HOST_NET_PRIVATE_TARGET` | 目标是私网 / 回环 / 链路本地 / `localhost` / `*.local` 等本地地址（域名解析出的任一地址也算），且发起方没有获授 `net.local`；云元数据地址 `169.254.169.254`、`fd00:ec2::254` 无论是否授权都报此码。非 retryable：要访问本机或局域网就为同一 worker 申请 `net.local` 并引导用户授权 |
| `PLUGIN_HOST_NET_REQUEST_BODY_ENCODING_INVALID` | `body_encoding: base64` 但正文不是合法 Base64；Host 不会把它当文本发出 |
| `PLUGIN_DEPENDENCY_BLOCKED` | 启用插件时，`required_services` 里有必需服务没装、版本不满足或没启用（message 里有服务名）；先装好并启用对应服务 |
| `GLOBAL_WORKER_DEPENDENCY_MISSING` | 调用全局服务时服务没装、没启用或版本不满足（见第 8 条） |
| `PLUGIN_WORKER_DEPENDENCY_MISSING` | 界面带 `service_id` 调用时，`required_services` 里没有一项的 `service_id` 和 `worker` 同时对得上这次调用；改清单或调用参数，见 `worker-security.md` |
| `PLUGIN_WORKSPACE_SESSION_EXPIRED` | Workspace session 已销毁 |
| `PLUGIN_WORKSPACE_PAYLOAD_TOO_LARGE` | 界面发往宿主的单条 Bridge 请求超过 1 MiB（`host.service.invoke` 为 48 MiB）。排查先量 `JSON.stringify(input).length`，大对象分块发送，见 `sdk-reference.md` 3.3；也可以先 `storage.blob.put` 再只给 Worker 传 `blob_id`（Worker 须自己获授 `storage.blob`） |
| `PLUGIN_PACKAGE_UNREADABLE` | 安装时：包不是合法插件包，封闭文件集不符（未声明 / 缺失文件）、重复 entry、路径越界等，用 `plugin_pack` 重新打包。打包时的含义见「打包错误」 |
| `PLUGIN_FILE_HASH_MISMATCH` | 包内文件与 `files` 哈希不符；重新打包，不要手改哈希 |
| `PLUGIN_AGENT_LITE_THREAD_NOT_FOUND` | `agent.lite` 指定的对话不存在或已被用户删掉；不可重试，从插件记录里删掉这个 id |
| `PLUGIN_AGENT_LITE_PROJECT_NOT_FOUND` | 新建对话指定的 `project_id` 不存在；不可重试，重新取项目列表或省略 `project_id` |
| `PLUGIN_AGENT_LITE_MODEL_NOT_ALLOWED` | `model_key` 不是用户有权用的模型；不可重试，重新取模型列表或省略 `model_key` |
| `PLUGIN_AGENT_LITE_REJECTED` | 宿主拒绝这一轮（模型闸门等），`details.reason` 带原因码；是否可重试看原因，不要紧密循环重发 |
| `PLUGIN_AGENT_LITE_UNAVAILABLE` | 窗口里调用 `agent.lite.*`、`agent.trigger` 或 `account.*` 时主窗口不可用（`retryable: true`，先提示用户打开主窗口）；或模型目录还没就绪（稍后重试）、发起后账号切换了（不要自动重发），这两种 `retryable` 是 `false`。按 `details.reason` 区分，见 `sdk-reference.md` 10.7 |
| `PLUGIN_TOPBAR_*` | 顶栏项向 Worker 取文字失败（`PROVIDER_FAILED`、`RESPONSE_INVALID`、`UNAVAILABLE`），或带 `entrypoint` 的顶栏项打开自己的界面失败（`SURFACE_OPEN_FAILED`）。宿主界面不显示这些错误，插件也收不到：取文字失败时顶栏保持上一次的文字，界面打不开时只显示清单里的 `label`。按 `manifest.md` 的 topbar_items 核对声明和 Worker 的返回值 |
| `PLUGIN_STARTER_IMAGE_INVALID` | 安装时示例卡背景图不合规：不在包里、不是 PNG / JPEG / 静态 WebP、超过 256 KB、宽高超过 1440 或是动图；message 是 `<路径>: <原因>`。动态卡（`starter.list`）的卡和背景不合规时不报错，宿主只丢掉那张卡或那个背景 |
| `PLUGIN_WINDOW_*` | 窗口 Bridge 错误，调用会返回的共 11 个：`NOT_DECLARED`、`LIMIT_REACHED`、`PERMISSION_DENIED`、`NOT_FOUND`、`LAYOUT_NOT_DECLARED`、`USER_ACTIVATION_REQUIRED`、`OPEN_FAILED`、`RATE_LIMITED`、`DISPLAY_NOT_FOUND`、`WEB_CONTENT_INVALID`、`WEB_ANY_DISABLED`，含义与处理见 `windows-surfaces.md` 第 8.6 节；只有 `OPEN_FAILED` 和 `RATE_LIMITED` 标为可重试 |

应用逻辑按 code 分支，不匹配 message。日志不得包含 token、凭据、绝对路径、完整 URL query、
原始 RPC payload 或用户正文。
