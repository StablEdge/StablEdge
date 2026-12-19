# 排障：Linux 专有问题

每条按「现象 → 原因 → Agent 自查 → 引导用户」写。和其他排障分册说法不一致时，Linux 上以本册为准。总原则：

- 数据目录在 `~/.config/StablEdge`、`~/.local/share/StablEdge`、`~/.cache/StablEdge`（设了 `XDG_*_HOME` 时在对应目录下），Agent 只能只读查看，不能改；不要建议用户删除、移动或替换里面的文件（见 `settings-linux.md`）。
- 要 `sudo` 的命令一律由用户本人在终端执行，Agent 只给命令、说明每条做什么；Agent 自查只用不改系统的只读命令。
- Skill 脚本因为沙箱不可用没跑时，不要改用终端或 shell 工具跑同一个脚本，那样脚本不受沙箱隔离。
- 要给技术支持的信息，用「设置 › 高级与诊断 › 诊断 › 打包日志」，错误码和原因码原样带上。

## 支持的系统与安装包

- 只有 x86_64，两种包：deb（文件名形如 `stabledge_0.4.6-1_amd64.deb`）和 rpm（形如 `stabledge-0.4.6-1.x86_64.rpm`），包名都是 `stabledge`。
- 最老支持到 glibc 2.35（Ubuntu 22.04 那一代）；更老的系统装上也起不来。
- 首版只做 Wayland 会话。
- Skill 脚本沙箱完整测过的系统：Ubuntu 24.04、Fedora 44；应当可用：Ubuntu 22.04、Debian 12 / 13、Fedora 43 / 45。按 `/etc/os-release` 的 `ID` 和 `VERSION_ID` 完全相同才算，衍生发行版（基于 Ubuntu 的其他发行版等）不算。不在名单里只是在沙箱状态页标「此系统未经验证」，沙箱能不能用只看自检。
- 发布时每个包附 GPG 签名（`.asc`）和 `SHA256SUMS`，签名公钥是 `stabledge-release.asc`。

## 安装

- Ubuntu / Debian：`sudo apt-get install ./stabledge_<版本>_amd64.deb`；Fedora：`sudo dnf install ./stabledge-<版本>.x86_64.rpm`。用包管理器装，下面的依赖会一起装上。
- 装好的程序在 `/usr/bin/stabledge`，同目录还有 `stabledge-agent-sidecar`、`stabledge-channel-connector`、`stabledge-sandbox`（沙箱启动器），其余文件在 `/usr/lib/stabledge`。
- deb 依赖：`git`、`bubblewrap`、`libasound2t64` 或 `libasound2`、`libdbus-1-3`、`libssl3`、`pkexec`、`libwebkit2gtk-4.1-0`、`libgtk-3-0`、`libayatana-appindicator3-1`。rpm 依赖 `git`、`bubblewrap`、`gstreamer1-plugins-good`、`polkit` 和对应的库。
- Linux 包不带 Git，用系统装的那份；不带 Google Chrome，Agent 后台浏览器要用户自己装（见下文）。
- Ubuntu 24.04 上 deb 安装时会顺带装好沙箱需要的 AppArmor 配置（见「Skill 脚本沙箱」）；rpm 不带这份配置，Fedora 用的是 SELinux，不拦沙箱。

Agent 自查：`cat /etc/os-release`、`uname -m`（应为 `x86_64`）、`ldd --version`（看 glibc 版本）、`dpkg -s stabledge` 或 `rpm -q stabledge`（装没装、装的哪一版）、`ls -l /usr/bin/stabledge*`。

## 卸载

- deb：`sudo apt remove stabledge` 卸程序和 AppArmor 配置，用户改过的 AppArmor 配置留成 `.dpkg-old`；`sudo apt purge stabledge` 另外删掉这些残留、`/var/lib/stabledge` 和 `/var/cache/stabledge`。
- rpm：`sudo dnf remove stabledge`，同时删 `/var/cache/stabledge`、`/usr/libexec/stabledge` 和留下的空目录。
- deb 和 rpm 的卸载脚本只动系统目录（AppArmor 配置、`/var/lib/stabledge`、`/var/cache/stabledge`、`/usr/libexec/stabledge` 等），不碰用户主目录下的数据目录，也不碰钥匙串；重装后数据还在。用户要彻底清掉自己的数据，先用「设置 › 数据与存储」里的重置（见 `settings-data.md`），不要让 Agent 去删目录。

## 更新

### 手动更新

下载新版的包，用安装时同样的方式装（见上文「安装」）。软件包的安装、升级脚本只动系统目录，主目录下的数据和钥匙串不受影响。

### 应用内更新怎么走

- 只有用 deb 或 rpm 包装上的应用能在应用内更新。不是用 deb 或 rpm 包装上的（比如把包里的文件解压出来直接运行）不能在应用内更新：应用不会替它去查新版本，检查更新查不到新版本；要更新就下载新的 deb 或 rpm 包手动安装。
- 更新窗口里出现「这台机器的安装方式不支持应用内更新，请前往下载页手动安装。」（码 `UPDATE_STAGING_PACKAGE_UNSUPPORTED`）时，窗口有「手动安装」按钮（打开下载页），照它手动安装。用 deb 或 rpm 装的也出现这句时，是下载到的安装包类型和本机对不上，手动安装后打包日志反馈。
- 安装要用包里带的更新安装小程序 `/usr/libexec/stabledge/stabledge-update-helper`。用 deb 或 rpm 装了、包里却没有它时，发现新版本后更新窗口显示「此构建不支持应用内安装，请前往下载页手动安装。」（码 `UPDATE_LINUX_HELPER_MISSING`），并给「手动安装」按钮：后台下载那一步就失败时直接弹出这个窗口；没走后台下载时（比如关了「自动更新」、必须安装的更新），在用户点「立即下载并安装」后显示。
- 流程：应用自己下载安装包（窗口只显示「正在下载安装包…」，没有百分比）→ 用户点「立即下载并安装」或「重启并更新」（必须安装的更新也一样）→ 系统弹出授权框，说明是「安装 StablEdge 更新需要管理员权限」，窗口里提示「安装需要系统授权，请在弹出的授权窗口中输入密码确认。」，每次都要输管理员密码，必须用户本人操作 → 小程序先验签名，再核对包类型、包名、架构、版本和磁盘空间；包管理器被占着时最多等 300 秒，然后交给 apt-get 或 dnf 装；它不联网 → 装好后应用自动重启。
- Linux 上没有「退出应用时自动安装」，开着「自动更新」也只是在后台下载，安装照样要用户授权。后台下载失败（比如断网）不打扰用户，下次检查更新时再试。
- 安装失败时应用照常运行、旧版还在。更新窗口显示下表里的提示，配「手动安装」按钮；安装包还在时主按钮是「重启并更新」（再装一次），安装包已删时是「重新下载」。应用不会自己重试，包括包管理器被占的情况。`UPDATE_LINUX_INSTALL_FAILED`、`UPDATE_LINUX_INSTALL_INCOMPLETE` 两种提示下面还附包管理器输出的最后一段，原样给技术支持。
- 下载好的安装包只在这次运行里有效：重启应用后要重新下载；同一版本重新发布过也会重新下载。

### 应用内更新的报错

退出码一栏是更新安装小程序的退出码，126、127 是 `pkexec` 的；「已删包」指安装包已被删除，重试会从头下载。

| 错误码（`UPDATE_LINUX_` 后半） | 退出码 | 界面提示 | 含义与处理 |
|---|---|---|---|
| `HELPER_MISSING` | — | 此构建不支持应用内安装，请前往下载页手动安装。 | 包里没有更新安装小程序；手动安装 |
| `ELEVATOR_MISSING` | — | 系统里没有可用的授权工具（pkexec），无法在应用内安装，请手动安装。 | 找不到 `pkexec`；手动安装 |
| `BAD_REQUEST` | 10 | 安装请求无效，请重试。 | 调用不对（身份、参数、包文件不合规等）；重试，还不行就打包日志 |
| `BAD_SIGNATURE` | 11 | 安装包签名校验没有通过，已删除，请重新下载。 | 已删包；点「重新下载」，不要手动装这个包 |
| `BAD_PACKAGE` | 12 | 安装包和这台机器不匹配，已删除，请重新下载或手动安装。 | 包类型、包名、架构或版本格式不对；已删包 |
| `NOT_NEWER` | 13 | 安装包不比当前版本新，已删除。 | 已装的不比它旧；已删包，不用装 |
| `SYSTEM_STATE` | 14 | 系统里的 StablEdge 安装状态异常，请手动安装。 | 查不到已装的包、已装版本认不出、没有 apt-get 或 dnf 等；手动安装，仍不行就打包日志 |
| `UNKNOWN_KEY` | 15 | 安装包的签名密钥不受信任，请手动安装。 | 签名密钥不是小程序认识的（换过更新密钥，又跳过了过渡版本）；手动安装新版 |
| `PACKAGE_HELD` | 16 | StablEdge 被系统包管理器锁定了版本，解除锁定后再试，或手动安装。 | deb 被 `apt-mark hold` 锁住了，小程序不替用户解除；用户确认要升级时自己先解除这个锁定再试 |
| `PKG_MANAGER_BUSY` | 20 | 系统包管理器正被其他程序占用，等它结束后再点重试。 | 等了 300 秒仍被别的安装或系统自动更新占着；等它跑完再点 |
| `INSTALL_FAILED` | 21 | 系统包管理器安装失败。 | 没装上，旧版还在；看提示下附的输出，打包日志给技术支持，或手动安装 |
| `NO_SPACE` | 22 | 磁盘空间不足，清理后再试。 | 由用户自己腾出空间，Agent 不替用户删文件 |
| `INSTALL_INCOMPLETE` | 23 | 安装没有完整完成，请重试，或手动安装。 | 装到一半；重试，或用安装命令手动重装新包 |
| `HELPER_BUSY` | 30 | 已经有一次更新安装在进行，请稍后再试。 | 等那一次结束 |
| `AUTH_CANCELLED` | 126 | 已取消系统授权，更新没有安装。 | 用户在授权框里取消了；要装就再点一次并输密码 |
| `AUTH_FAILED` | 127 | 系统授权没有通过，更新没有安装。 | 没有权限、授权出错，或桌面上没有授权代理弹不出框；手动安装 |
| `UNKNOWN_RESULT` | 其他 | 安装结果未知，请重启应用确认版本，或手动安装。 | 重启后看「关于」里的版本；没升上去就手动安装 |

下载阶段的提示：「安装包下载失败，请检查网络后重试。」「安装包保存失败，请检查磁盘空间后重试。」「这个版本已有更新的发布，请重新检查更新。」「安装包已不在，请重新下载。」（已删包）「安装包正在下载，请稍候。」；认不出的错误显示「更新没有完成，请重试，或前往下载页手动安装。」。

Agent 自查：`ls -l /usr/libexec/stabledge/stabledge-update-helper /usr/share/polkit-1/actions/com.stabledge.update.policy`（看这个包带不带应用内更新）、`command -v pkexec`、`df -h /var/cache`、`apt-mark showhold`（deb，看 `stabledge` 是否被锁定）。

## 关窗后窗口找不到了

- 现象：关闭主窗口后窗口不见了，程序还在跑；或者桌面上看不到托盘图标。
- 原因：「关闭主窗口时」选了「收起窗口，继续运行」。桌面有托盘时窗口收进托盘；没有托盘时窗口只是最小化。GNOME 要装 AppIndicator 一类扩展才有托盘，Fedora 默认就没有。
- Agent 自查：问用户用的是什么桌面；可以只读查有没有托盘区：
  `gdbus call --session --dest org.kde.StatusNotifierWatcher --object-path /StatusNotifierWatcher --method org.freedesktop.DBus.Properties.Get org.kde.StatusNotifierWatcher IsStatusNotifierHostRegistered`
  返回 `true` 是有托盘；报错或 `false` 是没有，应用这时会改成最小化。
- 引导用户：没有托盘时从任务栏或活动概览点回窗口；想要托盘就装桌面的托盘扩展（装好后下次收起就生效，不用重启应用）；不想收起就把「设置 › 通用 › 窗口与启动 › 关闭主窗口时」改成「直接退出」或「每次询问」。

## 登录与钥匙串

Linux 上登录会话存在系统钥匙串（Secret Service，如 GNOME 钥匙串或 KWallet）里；存不了就不让登录，不会改存到别处。点「登录」后、发出账号密码之前，应用先检查钥匙串，钥匙串锁着时请系统弹一次解锁框，最多等 120 秒；同一时间只弹一个框，框还开着时再点登录会直接报「没解开」。启动时恢复上次的会话和其他后台操作都不弹框。每次读写钥匙串最多等 8 秒。

**情况一：没有钥匙串**（`AUTH_KEYRING_UNAVAILABLE`，原因 `no_service`；写进去读不回来时为 `not_persisted`）

- 登录时提示：「没有可用的系统钥匙串，无法安全保存登录会话，暂时不能登录。请安装 GNOME 钥匙串或 KWallet，并在桌面会话中登录系统，然后重试。」
- 启动时提示：「没有找到可用的系统钥匙串，读不到上次保存的登录会话，已回到登录页。请安装 GNOME 钥匙串或 KWallet，并在桌面会话中登录系统，然后重新登录。」
- 原因：会话总线上没有钥匙串服务，或者服务不应答（比如没装、不是从桌面会话登录的）。不弹框，登录被拦住。
- 引导用户：用系统的软件包管理器装上 GNOME 钥匙串或 KWallet，从图形桌面登录系统后再登录应用。

**情况二：钥匙串锁着或还没建默认钥匙串**（`AUTH_KEYRING_LOCKED`，原因 `locked`、`unlock_not_completed`、`call_timed_out`；或 `AUTH_KEYRING_UNAVAILABLE` 原因 `no_default_keyring`）

- 登录时提示：「系统钥匙串已锁定或尚未创建，无法安全保存登录会话，暂时不能登录。请在系统的密码与密钥管理工具中解锁或创建默认钥匙串，然后重试。」
- 启动时提示：「系统钥匙串已锁定或尚未创建，读不到上次保存的登录会话，已回到登录页。点「登录」时会请系统弹出解锁框；也可以先在系统的密码与密钥管理工具中解锁或创建默认钥匙串。」
- 原因：默认钥匙串锁着且解锁框被取消、没在时限内解开，或者服务在但还没有默认钥匙串（这种不弹框）。
- 引导用户：再点「登录」并在系统弹出的框里解锁；没有默认钥匙串时先在系统的密码与密钥管理工具里建一个。各桌面里具体怎么操作本手册没写，说不准时如实告诉用户。

**情况三：其他存取失败**（`AUTH_SESSION_OP_FAILED`）

- 提示：「系统钥匙串不可用，无法安全保存登录会话。请解锁系统凭据管理器后重试。」
- 引导用户：解锁后重试；反复出现就打包日志。

退出登录不会卡在钥匙串上：删不掉的条目只把条目名记在主数据目录的 `keyring-pending-deletes-v1.json` 里（不含任何机密），这些会话当作已删除，重启后不会自动登录回去，等钥匙串能用了再自动清掉。

Agent 自查（只读，按应用自己的检查顺序）：`gdbus call --session --dest org.freedesktop.secrets --object-path /org/freedesktop/secrets --method org.freedesktop.Secret.Service.ReadAlias default`。报错多半是情况一；返回 `'/'` 是还没有默认钥匙串；返回别的路径时，再用 `gdbus call --session --dest org.freedesktop.secrets --object-path <返回的路径> --method org.freedesktop.DBus.Properties.Get org.freedesktop.Secret.Collection Locked` 看是否锁着。也可以 `echo $DBUS_SESSION_BUS_ADDRESS` 确认是在桌面会话里。

## Skill 脚本沙箱

Linux 上 Skill 脚本（以及插件的后台进程）在 bubblewrap 加 Landlock 的沙箱里跑，启动器是 `/usr/bin/stabledge-sandbox`。沙箱起不来时脚本被拒绝运行，不会改成不隔离地跑。`.sh` 脚本用系统的 bash。

- 现象：`run_script` 报 `SKILL_SCRIPT_SANDBOX_UNAVAILABLE`。Linux 上它不可重试；错误体里可能带 `reason` 字段（原因码），提示里会接一句原因并指到「设置 › 高级与诊断 › 沙箱状态」。
- Agent 自查：先看提示里的原因码；没有就请用户打开「设置 › 高级与诊断 › 沙箱状态」把原因码念给你。也可以只读跑一次自检：`/usr/bin/stabledge-sandbox probe`，看输出里的 `usable=` 和 `reason=`。
- 修好后点状态页的「重新检查」，或者直接再运行脚本，都不用重启应用（每次都重新自检）。

| 原因码 | 原因 | 引导用户 |
|---|---|---|
| `SBX_BWRAP_NOT_FOUND` | 系统里没有 bubblewrap | 用系统的软件包管理器装上 bubblewrap（deb、rpm 都把它列为依赖，正常用包管理器装的应用不会缺） |
| `SBX_BWRAP_UNTRUSTED` | bubblewrap 不是 root 所有、其他用户改不了的普通文件，或检查不了 | 用软件包管理器重新安装 bubblewrap；还不行就带原因码反馈 |
| `SBX_BWRAP_VERSION_UNKNOWN` | 读不出 bubblewrap 的版本 | 重新安装或升级 bubblewrap |
| `SBX_USERNS_DISABLED` | 系统禁止普通程序创建用户命名空间 | 系统级设置，需要这台电脑的管理员放开 |
| `SBX_USERNS_APPARMOR` | AppArmor 限制普通程序创建用户命名空间，沙箱组件没被放行（Ubuntu 24.04 常见） | 照沙箱状态页「修复办法」里的命令做，见下文 |
| `SBX_LANDLOCK_UNAVAILABLE` | 内核不支持或没启用 Landlock | 需要支持并启用了 Landlock 的内核，或换受支持的系统版本 |
| `LAUNCHER_MISSING` | 沙箱启动器文件不在，没装全或不是用我们的包装的 | 重新安装软件包 |
| `PROBE_PROTO_TOO_OLD` | 沙箱组件的版本和应用对不上（常见于换了包还没重启应用） | 重启应用；还不行就重新安装软件包 |
| `SBX_SELFTEST_FAILED`、`PROBE_*` 其他码 | 自检没过，说不清是哪一项 | 再点一次「重新检查」；还不行重装软件包，带原因码反馈 |

Agent 自查用的只读命令：`command -v bwrap && ls -l "$(command -v bwrap)"`、`bwrap --version`、`ls -l /usr/bin/stabledge-sandbox`、`sysctl kernel.apparmor_restrict_unprivileged_userns`（Ubuntu 24.04 上为 1 时要靠 AppArmor 配置放行）。

### `SBX_USERNS_APPARMOR` 的修复办法

沙箱状态页按实际情况给五种建议之一，提示是：「在终端里按顺序执行下面的命令，需要管理员权限。哪一条报错就停下，不要接着执行后面的；都成功后点「重新检查」。」页面上的命令以页面为准，可以点「复制」：

| 建议 | 情况 | 命令 |
|---|---|---|
| 安装 | AppArmor 配置没装上，包里带的那份还在 | `sudo apparmor_parser -r /usr/share/stabledge/apparmor/stabledge-sandbox`，再 `sudo install -m 644 /usr/share/stabledge/apparmor/stabledge-sandbox /etc/apparmor.d/stabledge-sandbox` |
| 恢复包里那份 | 现有配置和包里带的不一样（现有的会被覆盖） | 同上两条 |
| 重装软件包 | 配置没装上，包里那份也不在 | 不给命令，重新安装软件包 |
| 启用 | 配置被停用了 | `sudo rm /etc/apparmor.d/disable/stabledge-sandbox`，再 `sudo apparmor_parser -r /etc/apparmor.d/stabledge-sandbox` |
| 重新加载 | 配置在但没生效 | `sudo apparmor_parser -r /etc/apparmor.d/stabledge-sandbox`；还不行就重装软件包 |

「恢复」和「启用」两种情况，先问用户是不是自己或管理员有意改的、有意停用的；是的话不要替他们改回去。deb 只在系统有 `/etc/apparmor.d/abi/4.0`、有 `apparmor_parser`、`kernel.apparmor_restrict_unprivileged_userns` 为 1 时才装这份配置，所以在别的系统上看不到它是正常的。

### 其他 Skill 脚本报错

| 错误码 | 原因 | 处理 |
|---|---|---|
| `SKILL_SCRIPT_SANDBOX_TEMP_ON_MEMORY_FS` | 本机数据目录（脚本临时目录所在处）在 tmpfs、ramfs 这类内存文件系统上，沙箱的内存上限管不住，脚本没跑 | 让用户启动应用时把 `XDG_DATA_HOME` 设成磁盘上的目录，再重启应用；重试无效 |
| `SKILL_SCRIPT_WORKSPACE_OVERLAPS_SANDBOX_TEMP` | 对话的工作区就是应用的 `sandbox-tmp` 目录或在它里面 | 同下文「工作区落在应用数据目录里」 |
| `SKILL_SCRIPT_MEMORY_LIMIT_EXCEEDED` | 这次调用所有进程加起来超了整组内存上限（只在系统支持整组上限时有），已被结束，不交输出 | 缩小处理的数据量，或分批处理 |
| `SKILL_SCRIPT_WORKSPACE_PROTECTED` | 工作区就是应用数据目录或在其中 | 见下文「工作区落在应用数据目录里」 |
| `SKILL_SCRIPT_BASH_RUNTIME_NOT_FOUND` | 系统里找不到可用的 bash，`.sh` 脚本跑不了 | 用系统的软件包管理器装上 bash |

整组资源上限要靠用户的 systemd 管理器和 cgroup v2；系统给不出时脚本照样在沙箱里跑，只是没有这一层上限，不报错。

### 工作区落在应用数据目录里

- 现象：`run_script` 报 `SKILL_SCRIPT_WORKSPACE_PROTECTED`，提示说项目目录就是 StablEdge 的应用数据或安装目录、或位于其中，重试无效。
- 原因：对话的工作区（项目文件夹）就是下面某一处，或在它里面：主数据目录 `~/.config/StablEdge`；整个本机数据目录 `~/.local/share/StablEdge`（设了 `XDG_CONFIG_HOME`、`XDG_DATA_HOME` 时按对应位置算）；按应用标识命名的那几处数据目录。本机数据目录里有应用之后会在沙箱外加载的文件，脚本在这里跑可能改到它们，所以一律不跑。工作区在 `sandbox-tmp` 里面时报的是上表的 `SKILL_SCRIPT_WORKSPACE_OVERLAPS_SANDBOX_TEMP`，处理一样。
- 反过来，工作区包住这些目录（比如拿主目录当工作区）时脚本照常运行，这几处在沙箱里看起来是空的。工作区包住应用安装目录时会被拒绝；用 deb 或 rpm 装的应用在 `/usr` 下，普通项目碰不到。
- Agent 自查：看当前工作区的绝对路径是否以上面这些目录开头；`echo "$XDG_CONFIG_HOME" "$XDG_DATA_HOME"` 看有没有改过位置。
- 引导用户：把项目改绑到这些目录以外的普通文件夹，在那个项目里新建对话再运行。不要建议把文件挪进或挪出应用数据目录。

## Agent 后台浏览器（Google Chrome 或 Chromium）

- 现象：`browser` 工具报错，工具卡显示「这台电脑没有安装 Google Chrome，也没有安装 Chromium，后台浏览器用不了。……」（码 `AGENT_BROWSER_CHROME_NOT_INSTALLED`）或「这台电脑上的 Google Chrome 或 Chromium 版本太旧，后台浏览器用不了。……」（码 `AGENT_BROWSER_CHROME_TOO_OLD`）。
- 原因：Linux 上后台浏览器用用户自己装的 Google Chrome，没有时用 Chromium。第一次真要用时才在 `PATH` 里依次找 `google-chrome-stable`、`google-chrome`、`chromium`、`chromium-browser`，并用 `--version` 确认是 Google Chrome 或 Chromium；Edge 等不算。都找不到或都太旧时不回落到别的引擎。
- Agent 自查：`command -v google-chrome-stable google-chrome chromium chromium-browser`，再对找到的那个跑 `--version`（输出应以 `Google Chrome` 或 `Chromium` 开头）。
- 引导用户：安装 Google Chrome（或系统软件源里的 Chromium），或把已装的升到新版；装好后直接再试，不用重启应用。
- snap 版 Chromium 不支持：工具卡显示「这台电脑上的 Chromium 是 snap 版，后台浏览器用不了。……」（码 `AGENT_BROWSER_CHROME_PACKAGING_UNSUPPORTED`）。snap 版读不到应用放在家目录隐藏目录里的资料目录。命令在 `/snap/` 下，或 `--version` 输出末尾带 `snap`，就是 snap 版。引导用户安装 Google Chrome（官方 deb/rpm）；不要建议改资料目录位置。

其他 Linux 上的限制：

- 内核低于 5.11 的系统上后台浏览器用不了，启动时报错里会写「多半是系统内核太旧，需要 5.11 或更新」。Agent 用 `uname -r` 确认后告诉用户这是已知限制，要升级系统内核。
- 遇到网站的人机验证页时，Linux 上不会自动换成真实窗口重试。Agent 拿不到页面内容时如实告诉用户，不要反复重试。

## 专用 Chrome 窗口打不开

网页标签工具条上的「在专用 Chrome 窗口打开」失败时，宿主的码是 `BROWSER_TAB_OP_FAILED`，界面按原因显示：

| 提示 | 原因 | 引导用户 |
|---|---|---|
| 这台电脑没有安装 Google Chrome，安装后再点一次，不需要重启应用。 | 没装 Google Chrome | 装上后再点 |
| 这台电脑上的 Google Chrome 版本太旧，更新后再点一次，不需要重启应用。 | 版本太旧 | 更新后再点 |
| 专用 Chrome 窗口没能打开：上一次打开的那个专用 Chrome 窗口还没关。把它的标签都关掉后再点一次。 | 专用窗口的资料目录还被上一次打开的那个 Chrome 窗口占着（不是用户平时自己用的 Chrome） | 把那个窗口的标签都关掉再点；找不到那个窗口时注销后重新登录系统 |
| 专用 Chrome 窗口没能打开，请稍后再点一次。 | 其他原因 | 稍后再点；反复失败就打包日志 |

## Agent 操作不了我正在看的网页

- 现象：`browser` 工具带 `target="user"` 的点击、输入、按键、滚动、导航、执行脚本报 `BROWSER_USER_TAB_READONLY_SURFACE`。
- 原因：Linux 上用户的网页标签对 Agent 只读，只能取文字和截图；截图要标签正显示在屏幕上，隐藏时报 `BROWSER_USER_TAB_HIDDEN`。专用 Chrome 窗口是用户自己用的，Agent 读不到也操作不了。
- Agent 该怎么做：不要重试；在后台浏览器里 `open` 同一个网址再操作。用户说的页面在专用 Chrome 窗口里时，请用户把网址发过来。

## 清除浏览数据没有全部完成

- 现象：「设置 › 浏览器 › 清除浏览数据」点「立即清除」后提示「清除没有全部完成：…」（码 `BROWSER_DATA_CLEAR_FAILED`）。
- 原因：Linux 上要清编辑器里的网页标签和专用 Chrome 窗口两处，各清各的，每处最多等 20 秒。冒号后的英文说明哪处失败：`embedded browser tabs` 是网页标签，`shared Chrome` 是专用 Chrome；写着 `succeeded` 的那处已经清掉了。
- 引导用户：再点一次「立即清除」，专用 Chrome 窗口开着也能清，不用先关；反复失败就打包日志，提示原文带上。清的范围见 `settings-linux.md`。

## 设置里找不到某一页

Linux 上不显示的有 Windows 沙盒联网、开机启动开关等；「插件」「插件开发」两页只有提前开放插件的预览包有，正式渠道的标准包没有；「清除浏览数据」照常显示。整表见 `settings-linux.md`。用户找不到时先确认是不是这几项，再说明这个包里没有，不要让用户去找。
