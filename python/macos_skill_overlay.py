"""构建期把内置 Skill 的 Windows 专属说明改写成 macOS 版（mac 分支，保护清单 §52）。

domode 的内置手册 `stabledge` 只按 Windows 写：默认终端是 PowerShell / CMD、Skill 沙盒联网组件要管理员授权、
数据目录写 `%APPDATA%`、快捷键写 Ctrl、窗口关闭说任务栏 / Alt+F4……这些照搬到 Mac 上会误导用户。

做法：源文件不动（Windows 行为与合并零冲突），`build.py` 在 macOS 上把内置 Skill 拷到暂存目录后调用
`apply_macos_overlay()`，按「原文锚点 → mac 文案」逐条替换，再交给 PyInstaller。

- 锚点必须在原文里**恰好出现一次**，否则构建失败（`OverlayError`）：domode 改了这段文案，要按新原文重写对应条目，
  不能悄悄发出 Windows 版。
- 替换后用 `WINDOWS_ONLY_PATTERNS` 再扫一遍：domode 新增了 Windows 专属内容、这里还没跟上时同样构建失败。
- 门禁：`app/skills/test_macos_skill_overlay.py`（任何平台都跑，合并 domode 后先跑它）。
"""

from __future__ import annotations

import re
from pathlib import Path

__all__ = [
    "OVERLAYS",
    "WINDOWS_ONLY_PATTERNS",
    "OverlayError",
    "apply_macos_overlay",
    "find_windows_only_text",
    "overlay_text",
]


class OverlayError(RuntimeError):
    """锚点缺失 / 重复，或改写后仍有 Windows 专属内容。"""


# (相对内置 Skill 根目录的路径, 原文锚点, mac 文案)。锚点照抄原文，含标点。
OVERLAYS: tuple[tuple[str, str, str], ...] = (
    # ---------- SKILL.md ----------
    (
        "stabledge/SKILL.md",
        "- 本手册没写到的内容就说没写到，不要编造；",
        "- 当前是 StablEdge 的 macOS 版：快捷键用 ⌘（Command），系统设置指 macOS「系统设置」，"
        "文件管理器是「访达」，托盘指菜单栏右侧的 StablEdge 图标；没有「默认终端」「Windows 沙盒联网」两页。\n"
        "- 本手册没写到的内容就说没写到，不要编造；",
    ),
    (
        "stabledge/SKILL.md",
        "通用组：语言与外观、主题、对话、岛、窗口与启动、通知六页的每一项（做主题交给内置技能 `theme-creator`）；",
        "通用组：语言与外观、主题、对话、岛、窗口与启动、通知六页的每一项（做主题交给内置技能 `theme-creator`），"
        "含 macOS 系统授权、合盖继续工作、系统通知、电脑控制权限；",
    ),
    (
        "stabledge/SKILL.md",
        "默认终端、打开方式、插件、诊断、Skill 脚本沙箱联网、插件开发、检查更新；",
        "打开方式、插件、诊断、插件开发、检查更新；",
    ),
    (
        "stabledge/SKILL.md",
        "启动失败页的各类原因、升级界面、检查更新与下载安装失败、开机启动、打包日志；",
        "启动失败页的各类原因、升级界面、检查更新与下载安装失败、开机启动、macOS 系统权限与合盖、打包日志；",
    ),
    # ---------- settings-general.md ----------
    (
        "stabledge/references/settings-general.md",
        "设置页顶部有「搜索设置」（Ctrl F），",
        "设置页顶部有「搜索设置」（⌘F），",
    ),
    (
        "stabledge/references/settings-general.md",
        "| 窗口背景 | 透明 / 弱透明 / 纯色 | 纯色时不使用系统毛玻璃；低图形模式开启时固定为纯色，关掉低图形模式后才能调 |",
        "| 窗口背景 | 透明（Mac 默认）/ 弱透明 / 纯色 / 液态玻璃（macOS 26+） | 纯色时不使用系统毛玻璃；"
        "低图形模式开启时固定为纯色，关掉低图形模式后才能调 |",
    ),
    (
        "stabledge/references/settings-general.md",
        "| 字体 | 鸿蒙字体、系统默认、微软雅黑、苹方、思源黑体、Inter、宋体、楷体，或「添加字体文件」导入自定义字体 |",
        "| 字体 | 鸿蒙字体、系统默认、苹方、宋体、楷体，或「添加字体文件」导入自定义字体（Mac 没有自带微软雅黑、思源黑体、Inter，"
        "这几项不显示） |",
    ),
    (
        "stabledge/references/settings-general.md",
        "开启后在资源管理器、编辑器或终端里改了项目文件，",
        "开启后在访达、编辑器或终端里改了项目文件，",
    ),
    (
        "stabledge/references/settings-general.md",
        "- 开机启动：登录系统后自动启动 StablEdge，只驻留在托盘，不弹出主窗口。",
        "- 开机启动：登录 Mac 后自动启动 StablEdge，只在菜单栏显示图标（界面里叫「托盘」），不弹出主窗口。"
        "登记为系统的登录项，可在「系统设置 › 通用 › 登录项与扩展」里看到。",
    ),
    (
        "stabledge/references/settings-general.md",
        "- 关闭主窗口时：每次询问 / 最小化到托盘 / 直接退出。作用于标题栏关闭按钮、任务栏和 Alt+F4。",
        "- 关闭主窗口时：每次询问 / 最小化到托盘 / 直接退出。作用于窗口左上角的红色关闭按钮。"
        "「最小化到托盘」会隐藏窗口，点程序坞里的 StablEdge 图标或菜单栏图标即可找回；彻底退出用 ⌘Q 或菜单栏图标里的退出。",
    ),
    (
        "stabledge/references/settings-general.md",
        "- Ctrl+H 快捷键：首次使用时询问 / 最小化窗口 / 只留磨砂背景（隐去全部界面，再按一次恢复）。"
        "用户说「界面突然全没了只剩背景」时，多半是按了 Ctrl+H，再按一次即可恢复。",
        "- ⌃⌘H 快捷键（Control + Command + H）：首次使用时询问 / 最小化窗口 / 只留磨砂背景（隐去全部界面，再按一次恢复）。"
        "用户说「界面突然全没了只剩背景」时，多半是按了 ⌃⌘H，再按一次即可恢复。"
        "⌘H 是 macOS 的「隐藏 StablEdge」，点程序坞图标即可找回。\n"
        "\n"
        "以下几节只在 macOS 上有，位于同一页「窗口与启动」：\n"
        "\n"
        "- macOS 系统授权 › 全量授权向导：「打开授权向导」一次查看并申请通知、辅助功能、屏幕录制、桌面 / 文稿 / 下载文件夹、"
        "自动化（浏览器）与完全磁盘访问（可选）。登录后权限不全时会自动弹出。系统弹框选「允许」；已经拒绝过的项不会再弹框，"
        "要点「打开系统设置」勾选 StablEdge，切回窗口后状态自动刷新。打开屏幕录制时系统提示退出，选「稍后」即可。\n"
        "- 合盖继续工作（macOS 13+）：合上盖子 Mac 也不睡眠，手机和微信等远端控制照常连得上。电量低于设定值（默认 20%）"
        "或过热时自动恢复睡眠，接上电源 / 降温后自动恢复；退出 StablEdge 时恢复睡眠。由「后台助手」实现，"
        "第一次打开要到「系统设置 › 通用 › 登录项与扩展 › 允许在后台」里打开 StablEdge 那一行（按字母排序，图标是黑底白色的 S；"
        "公司名「Hangzhou Wainao Zhineng Technology Co., Ltd」那一行不是），系统可能要求输入 Mac 密码。"
        "菜单栏的 StablEdge 图标里也能开关。\n"
        "- 系统通知：显示通知权限状态，可「开启通知」。被拒绝后系统不会再弹询问框，要到「系统设置 › 通知 › StablEdge」打开"
        "「允许通知」；想让通知一直留在屏幕上直到处理，提醒样式选「提醒」。\n"
        "- 电脑控制权限：开启「本电脑模式」的插件（如电脑控制）需要「辅助功能」和「屏幕录制」两项，未授权时点「请求授权」或"
        "「打开系统设置」。",
    ),
    # ---------- capabilities-workspace.md ----------
    (
        "stabledge/references/capabilities-workspace.md",
        "| Ctrl + F | 在当前聚焦栏查找（对话 / 文件 / 编辑器） |\n"
        "| Ctrl + Shift + F | 搜索全部对话 |\n"
        "| Ctrl + Shift + N | 新建文件 |\n"
        "| Ctrl + 点击 | 在编辑器中直接打开对话里的文件 |\n"
        "| Ctrl + H | 最小化窗口，或「只留磨砂背景」 |",
        "| ⌘F | 在当前聚焦栏查找（对话 / 文件 / 编辑器） |\n"
        "| ⇧⌘F | 搜索全部对话 |\n"
        "| ⇧⌘N | 新建文件 |\n"
        "| ⌘ + 点击 | 在编辑器中直接打开对话里的文件 |\n"
        "| ⌃⌘H | 最小化窗口，或「只留磨砂背景」 |",
    ),
    (
        "stabledge/references/capabilities-workspace.md",
        "Ctrl + H 首次按下时会弹窗让用户选；",
        "⌃⌘H 首次按下时会弹窗让用户选；",
    ),
    (
        "stabledge/references/capabilities-workspace.md",
        "再按 Ctrl + H、Esc 或双击恢复。",
        "再按 ⌃⌘H、Esc 或双击恢复。⌘H 是 macOS 自带的「隐藏 StablEdge」，与它不同。",
    ),
    (
        "stabledge/references/capabilities-workspace.md",
        "- 终端：在编辑器里新建终端标签，默认 shell 类型由「设置 › 系统与插件 › 默认终端」决定。",
        "- 终端：在编辑器里新建终端标签，固定使用 zsh，会加载用户自己的 `~/.zshrc`（macOS 版没有「默认终端」设置）。",
    ),
    # ---------- modes-focus.md ----------
    (
        "stabledge/references/modes-focus.md",
        "- 命令非 0 退出：只对本地 PowerShell / Bash 终端有效；SSH 与 CMD 终端只看关键词。",
        "- 命令非 0 退出：只对本地 zsh / Bash 终端有效；SSH 终端只看关键词。",
    ),
    (
        "stabledge/references/modes-focus.md",
        "可以用 `Tee-Object -Append` / `tee -a` 写进文件",
        "可以用 `tee -a` 写进文件",
    ),
    # ---------- settings-agent.md ----------
    (
        "stabledge/references/settings-agent.md",
        "- 全局模式：整台电脑（排除系统核心目录）；Windows、Program Files 等系统核心目录始终受保护。",
        "- 全局模式：整台电脑（排除系统核心目录）；`/bin`、`/sbin`、`/usr/bin`、`/usr/sbin`、`/dev` 等系统核心目录始终受保护，"
        "`/System` 另由 macOS 系统完整性保护。访问桌面、文稿、下载、外接磁盘等位置时 macOS 还会弹框询问，"
        "需要用户点「允许」（见 `settings-general.md` 的「macOS 系统授权」）。",
    ),
    # ---------- settings-browser.md ----------
    (
        "stabledge/references/settings-browser.md",
        "选复制后需要重启，重启时在 WebView2 启动前完成迁移。",
        "选复制后需要重启，重启时在浏览器内核启动前完成迁移。",
    ),
    (
        "stabledge/references/settings-browser.md",
        "Agent 在后台使用系统 Edge 的独立无界面实例浏览网页，不占用、不打扰用户正在用的浏览器标签。",
        "Agent 在后台用独立的无界面浏览器浏览网页，不占用、不打扰用户正在用的浏览器标签。引擎按本机情况自动选："
        "装了 Chrome、Edge、Brave、Vivaldi 等 Chromium 内核浏览器时用它的独立无界面实例；都没装时用内置 WebKit"
        "（Safari 内核）的隐藏窗口。设置页会写明当前用的是哪个。",
    ),
    (
        "stabledge/references/settings-browser.md",
        "| 自动共享 | Agent 浏览器与内嵌浏览器双向同步 Cookie，可直接使用用户在内嵌浏览器里已登录的网站 |\n"
        "| 询问 | Agent 第一次打开某个网站时问用户用哪个登录（内嵌浏览器的登录 / 本机 Edge 的登录 / 不登录），按网站记住 |\n"
        "| 不共享 | Agent 使用独立身份和保管箱中属于它自己的账号，并清理共享数据 |\n"
        "\n"
        "- 选「询问」并用本机 Edge 的登录时：Edge 的 Cookie 只读取不回写，读取时需要先完全关闭 Edge；"
        "只有旧版 Edge 的 Cookie 能读到，新版 Edge 的应用绑定加密 Cookie 读不到。",
        "| 自动共享 | 用内置 WebKit 时，Agent 与内嵌浏览器共用同一份网站数据，可直接使用用户在内嵌浏览器里已登录的网站；"
        "用 Chromium 内核浏览器时 macOS 版暂不支持（标「暂不支持」），Agent 不会带入内嵌浏览器的登录态 |\n"
        "| 询问 | Agent 第一次打开某个网站时弹卡询问：用内嵌浏览器的登录，或不登录，按网站记住。"
        "用内置 WebKit 时效果与「自动共享」相同；用 Chromium 内核浏览器时暂不支持，不会弹卡 |\n"
        "| 不共享 | Agent 使用独立身份和保管箱中属于它自己的账号，并清理共享数据。macOS 14 以下独立身份的登录只在单个标签内有效，"
        "关闭即清除 |\n"
        "\n"
        "- macOS 版不能读取本机其它浏览器（Chrome、Edge 等）里的登录态。要让 Agent 带着登录访问网站，在内嵌浏览器里登录，"
        "或把账号存成 Agent 自有账号。",
    ),
    (
        "stabledge/references/settings-browser.md",
        "浏览引擎（系统 Edge 无界面 / 内嵌 WebView2 回落）和活动会话数显示在「设置 › 高级与诊断 › 诊断」。",
        "浏览引擎（如「Google Chrome（无界面）」/「后台 WebKit（无界面）」）和活动会话数显示在「设置 › 高级与诊断 › 诊断」。",
    ),
    # ---------- settings-connect.md ----------
    (
        "stabledge/references/settings-connect.md",
        "凭据（令牌、密码、口令、密钥）一律只存系统凭据管理器 / 钥匙串，保存后不回显。",
        "凭据（令牌、密码、口令、密钥）一律只存 macOS 钥匙串，保存后不回显。",
    ),
    (
        "stabledge/references/settings-connect.md",
        "- 删除账号会把令牌从系统凭据管理器移除。",
        "- 删除账号会把令牌从钥匙串移除。",
    ),
    (
        "stabledge/references/settings-connect.md",
        "密码与口令只存系统凭据管理器，编辑时留空即保留原值。",
        "密码与口令只存钥匙串，编辑时留空即保留原值。",
    ),
    # ---------- settings-system-advanced.md ----------
    (
        "stabledge/references/settings-system-advanced.md",
        "## 系统与插件 › 默认终端\n"
        "\n"
        "- 默认终端：PowerShell / 命令提示符（CMD）。「新建终端」以及 Agent 未显式指定 shell 时使用。\n"
        "- 两种 shell 的启动命令行可改，旁边有「默认」恢复：PowerShell 默认加载 Profile 以识别 Conda、nvm 和用户 PATH，"
        "建议保留 `-NoExit`；CMD 默认允许 AutoRun 初始化，用 `/K` 保持交互并切到 UTF-8 代码页。"
        "用户说「终端里找不到 conda / nvm」时先查这里是否改掉了 Profile 加载。",
        "## 终端（macOS 没有「默认终端」页）\n"
        "\n"
        "- 用户新建的终端固定是 zsh，按登录 shell 启动，会加载用户自己的 `~/.zshenv`、`~/.zprofile`、`~/.zshrc`；"
        "Agent 自己的终端是 Bash。\n"
        "- 用户说「终端里找不到 conda / nvm / brew」时：先看这些工具的初始化是否写在 `~/.zshrc` / `~/.zprofile` 里"
        "（只写在 `~/.bash_profile` 里 zsh 读不到），改完新开一个终端标签。",
    ),
    (
        "stabledge/references/settings-system-advanced.md",
        "按住 Ctrl 单击总是在 StablEdge 中打开。",
        "按住 ⌘ 单击总是在 StablEdge 中打开。",
    ),
    (
        "stabledge/references/settings-system-advanced.md",
        "- 选项：应用内打开 / 系统默认程序 / 系统浏览器 / 在文件夹中显示 / 跟随大类 / 选择其他应用…。",
        "- 选项：应用内打开 / 系统默认程序 / 系统浏览器 / 在文件夹中显示（在访达中显示） / 跟随大类 / 选择其他应用…。",
    ),
    (
        "stabledge/references/settings-system-advanced.md",
        "包括不在任务栏显示的窗口，可「切换到」。",
        "包括不在程序坞显示的窗口，可「切换到」。",
    ),
    (
        "stabledge/references/settings-system-advanced.md",
        "原因：正常退出、用户退出、从托盘菜单退出、",
        "原因：正常退出、用户退出、从托盘菜单退出（Mac 上即菜单栏图标的菜单）、",
    ),
    (
        "stabledge/references/settings-system-advanced.md",
        "保存后可「在文件夹中显示」；",
        "保存后可「在文件夹中显示」（在访达中显示）；",
    ),
    (
        "stabledge/references/settings-system-advanced.md",
        "- 浏览引擎（系统 Edge 无界面 / 内嵌 WebView2 回落）和活动会话数：Agent 浏览器当前用哪个引擎、开着几个会话。\n"
        "\n"
        "## 高级与诊断 › Skill 脚本沙箱联网\n"
        "\n"
        "Skill 脚本沙箱联网：只安装一个按需启动的网络隔离组件，Skill 脚本经本次的代理访问任意 https 网站（包括内网、任意端口），"
        "也可直连本机服务，不能直连其他地址。\n"
        "\n"
        "| 状态 | 按钮 |\n"
        "|---|---|\n"
        "| 网络隔离服务已就绪 | 移除 |\n"
        "| 需要一次管理员授权 | 启用 |\n"
        "| 助手版本过旧，需要修复 | 修复 |\n"
        "| 开发模式需要启用前台辅助进程 | 退出应用后设置 `STABLEDGE_WFP_DEV_HELPER=1`，从同一终端重新运行 tauri dev |\n"
        "\n"
        "启用、修复和移除都要管理员授权（UAC），需要用户本人操作。Skill 脚本报 `SKILL_SCRIPT_SANDBOX_NETWORK_SETUP_REQUIRED` → 启用；"
        "报 `SKILL_SCRIPT_SANDBOX_NETWORK_HELPER_OUTDATED` → 修复。",
        "- 浏览引擎（如「Google Chrome（无界面）」/「后台 WebKit（无界面）」）和活动会话数：Agent 浏览器当前用哪个引擎、开着几个会话。\n"
        "\n"
        "## Skill 脚本联网（macOS 无需设置）\n"
        "\n"
        "macOS 上 Skill 脚本在系统沙箱（sandbox-exec）里运行，联网由每次运行专用的代理放行 https，"
        "不需要安装任何组件，也不需要管理员授权。macOS 版没有「Windows 沙盒联网」页。",
    ),
    (
        "stabledge/references/settings-system-advanced.md",
        "- 检查更新 → 有更新时「下载并安装」；下载完成后「重启并更新」。",
        "- 检查更新 → 有更新时「下载并安装」，下载、安装完成后应用自动重启到新版本。",
    ),
    (
        "stabledge/references/settings-system-advanced.md",
        "- 自动更新：发现新版本后在后台下载，下载完成后提示重启生效；部分版本会在退出应用时自动安装。"
        "关闭后改为手动下载安装；必须安装的更新不受此开关影响。",
        "- 自动更新：macOS 版不在后台预先下载，发现新版本时弹出更新窗口，由用户点「下载并安装」。"
        "必须安装的更新不受此开关影响。",
    ),
    # ---------- troubleshooting-startup-update.md ----------
    (
        "stabledge/references/troubleshooting-startup-update.md",
        "- Agent 只能只读查看 `%APPDATA%\\StablEdge`，不能改。",
        "- Agent 只能只读查看 `~/Library/Application Support/StablEdge`，不能改。",
    ),
    (
        "stabledge/references/troubleshooting-startup-update.md",
        "| 关闭同步盘、杀毒软件或打开着数据目录的文件管理器；",
        "| 关闭同步盘（iCloud 云盘等）、安全软件或打开着数据目录的访达窗口；",
    ),
    (
        "stabledge/references/troubleshooting-startup-update.md",
        "| 关闭同步盘、杀毒软件、备份工具后重新启动；",
        "| 关闭同步盘（iCloud 云盘等）、安全软件、备份工具（如时间机器正在备份）后重新启动；",
    ),
    (
        "stabledge/references/troubleshooting-startup-update.md",
        "| 后台服务组件不在，多半是安装不完整或被安全软件隔离 | 在安全软件隔离区恢复并信任 StablEdge；或重新下载安装，数据会保留 |",
        "| 后台服务组件不在，多半是安装不完整、应用包被改动或被安全软件隔离 | 在安全软件隔离区恢复并信任 StablEdge；"
        "或重新下载 .pkg 安装包安装，数据会保留 |",
    ),
    (
        "stabledge/references/troubleshooting-startup-update.md",
        "入口在「设置 › 关于」：「检查更新」→「下载并安装」→「重启并更新」。开启自动更新时会在后台下载，完成后提示重启。"
        "必须安装的更新会显示「立即下载并安装」。",
        "入口在「设置 › 关于」：「检查更新」→「下载并安装」，装好后应用自动重启。macOS 版不在后台预先下载，"
        "开启自动更新时发现新版本会弹出更新窗口。必须安装的更新会显示「立即下载并安装」。"
        "替换 /Applications 里的应用需要权限时，系统会弹框要 Mac 登录密码，输入后继续。",
    ),
    (
        "stabledge/references/troubleshooting-startup-update.md",
        "| `UPDATE_STAGING_IN_PROGRESS` | 已有一次后台下载在进行，或安装包已交给安装器、应用正在退出 | 稍后重试 |",
        "| `UPDATE_STAGING_IN_PROGRESS` | 已有一次下载在进行，或应用正在退出 | 稍后重试 |",
    ),
    (
        "stabledge/references/troubleshooting-startup-update.md",
        "| `UPDATE_STAGING_PACKAGE_UNSUPPORTED` | 更新包不是单个可执行安装包，或平台不支持后台下载 | 去官网下载页手动安装 |",
        "| `UPDATE_STAGING_PACKAGE_UNSUPPORTED` | macOS 不支持后台预先下载，属正常，只记日志 | 不用处理，按更新窗口点「下载并安装」 |",
    ),
    (
        "stabledge/references/troubleshooting-startup-update.md",
        "| `UPDATE_STAGED_NOT_FOUND` | 要装的版本没下载好，或磁盘上的文件与下载时记下的 SHA-256 对不上（登记已作废） | 重新下载 |\n"
        "| `UPDATE_STAGED_LAUNCH_FAILED` | 安装程序进程启动失败；应用不退出，登记保留 | 检查安全软件是否拦截安装程序，"
        "再点「重启并更新」，或改用手动「下载并安装」 |\n"
        "\n"
        "后台下载失败时界面不提示，只记日志，下次检查更新时会自动重试；「重启并更新」失败时界面回到手动的「下载并安装」。",
        "| 「下载并安装」后提示失败 | 下载或验签失败、没输 Mac 密码、/Applications 里的应用被占用或没有写权限 | "
        "检查网络后「重新下载」；仍失败就到官网下载最新 .pkg 安装包直接安装，数据会保留 |",
    ),
    (
        "stabledge/references/troubleshooting-startup-update.md",
        "- `AUTOSTART_READ_FAILED`：读不到系统开机启动项，或取不到当前程序路径，此时设置页不显示开关。"
        "引导用户重启应用；仍不显示就从系统设置的启动应用里管理。\n"
        "- `AUTOSTART_WRITE_FAILED`：写入或删除开机启动项失败，常见于被安全软件拦截。放行后重试。",
        "- `AUTOSTART_READ_FAILED`：读不到系统登录项，或取不到当前程序路径，此时设置页不显示开关。"
        "引导用户重启应用；仍不显示就到「系统设置 › 通用 › 登录项与扩展」的「登录时打开」里管理。\n"
        "- `AUTOSTART_WRITE_FAILED`：登记或取消登录项失败。用户在系统设置里关掉过 StablEdge 时，打开开关会跳到"
        "「系统设置 › 通用 › 登录项与扩展」，在那里重新允许后再试。\n"
        "- 直接从「下载」文件夹或磁盘映像里运行的 StablEdge（没装进「应用程序」文件夹）不能开启开机启动，先用安装包安装。",
    ),
    (
        "stabledge/references/troubleshooting-startup-update.md",
        "## 打包日志（诊断）",
        "## macOS 系统权限与合盖\n"
        "\n"
        "授权入口都在「设置 › 通用 › 窗口与启动」（见 `settings-general.md`）。被拒绝过的权限系统不会再弹框，"
        "只能到 macOS「系统设置 › 隐私与安全性」里对应的项手动勾选 StablEdge。\n"
        "\n"
        "| 现象 | 原因 | 引导用户 |\n"
        "|---|---|---|\n"
        "| Agent 读写桌面、文稿、下载或外接磁盘里的文件失败（Operation not permitted） | 没允许 StablEdge 访问该位置 | "
        "授权向导里点「请求授权」；拒绝过的到「隐私与安全性 › 文件与文件夹」打开，或开「完全磁盘访问」 |\n"
        "| 说「这个网页」时读不到浏览器当前页 | 没允许 StablEdge 控制该浏览器（自动化） | "
        "浏览器开着时在授权向导里申请「自动化（浏览器）」；拒绝过的到「隐私与安全性 › 自动化」打开 |\n"
        "| 电脑控制插件点不了、截不了图 | 缺「辅助功能」或「屏幕录制」 | 「电脑控制权限」一节授权；"
        "屏幕录制授权后仍不行就重启 StablEdge |\n"
        "| 收不到系统通知 | 通知权限被拒或被设为不提醒 | 「系统设置 › 通知 › StablEdge」打开「允许通知」 |\n"
        "| 合盖后手机 / 微信连不上电脑 | 没开「合盖继续工作」、后台助手待允许，或电量低 / 过热已自动暂停 | "
        "按设置里的状态行处理：待允许就到「登录项与扩展 › 允许在后台」打开 StablEdge 那一行；暂停的接上电源或降温后自动恢复 |\n"
        "| 语音听写打不开麦克风 | 没允许 StablEdge 使用麦克风 | 到「隐私与安全性 › 麦克风」打开 StablEdge |\n"
        "\n"
        "## 打包日志（诊断）",
    ),
    # ---------- troubleshooting-chat-agent.md ----------
    (
        "stabledge/references/troubleshooting-chat-agent.md",
        "| 麦克风打不开 | 检查设备和 Windows 的麦克风隐私权限 |",
        "| 麦克风打不开 | 检查设备，以及「系统设置 › 隐私与安全性 › 麦克风」里是否允许了 StablEdge |",
    ),
    # ---------- troubleshooting-tools-sandbox.md ----------
    (
        "stabledge/references/troubleshooting-tools-sandbox.md",
        "（只支持 POSIX sh 与 Windows PowerShell）",
        "（只支持 POSIX sh 与远端 Windows 主机上的 PowerShell）",
    ),
    (
        "stabledge/references/troubleshooting-tools-sandbox.md",
        "Skill 脚本在 Windows 沙箱里运行，只能在本地项目里运行。\n"
        "\n"
        "| 错误码 | 含义 | 处理 |\n"
        "|---|---|---|\n"
        "| `SKILL_SCRIPT_BASH_RUNTIME_NOT_FOUND` | 运行 `.sh` 脚本时找不到 Git Bash | 请用户安装 Git for Windows |\n"
        "| `SKILL_SCRIPT_SANDBOX_NETWORK_SETUP_REQUIRED` | 脚本声明要联网，但 Skill 脚本沙箱联网组件没装 | "
        "请用户到「设置 › 高级与诊断 › Skill 脚本沙箱联网」点「启用」（要管理员授权，用户本人操作） |\n"
        "| `SKILL_SCRIPT_SANDBOX_NETWORK_HELPER_OUTDATED` | 联网组件是旧版本 | 同一页点「修复」 |\n"
        "| `SKILL_SCRIPT_SANDBOX_PREPARING` / `SKILL_SCRIPT_SANDBOX_PREPARE_RESUMING` | 首次在这个项目里运行，"
        "沙箱授权还在后台准备（或接着上次中断继续），等了 15 秒没铺完；脚本没启动 | 稍后重试 |\n"
        # 同项目联网方式冲突只有 Windows 的网络共享会报（windows_network_share），mac 不会出现。
        "| `SKILL_SCRIPT_SANDBOX_NETWORK_BUSY` | 同一项目里正有联网方式不同的脚本在跑；脚本没启动 | 等那个脚本结束再试 |\n",
        "Skill 脚本在 macOS 系统沙箱（sandbox-exec）里运行，只能在本地项目里运行。联网经每次运行专用的代理放行 https，"
        "不需要安装组件或管理员授权；`.sh` 脚本用系统自带的 `/bin/bash`。\n"
        "\n"
        "| 错误码 | 含义 | 处理 |\n"
        "|---|---|---|\n",
    ),
    (
        "stabledge/references/troubleshooting-tools-sandbox.md",
        "| `SKILL_SCRIPT_SANDBOX_UNAVAILABLE` | 系统沙箱当前不可用 | 重启应用后重试；仍不行就打包日志 |\n"
        "| `SKILL_SCRIPT_SANDBOX_MASK_INCOMPLETE` | 启动前的保护核验没通过，脚本没启动 | 重试；反复出现就打包日志 |\n"
        "| `SKILL_SCRIPT_SANDBOX_RESTORE_FAILED` | 脚本已运行，但结束后受保护目录的权限没能恢复原样 | "
        "视为脚本可能已执行；重启应用（下次启动会自动恢复），打包日志 |\n"
        "\n"
        "- 没有声明要联网的脚本遇到联网组件没装或是旧版时，不报错，而是断网继续跑，stderr 第一行以 "
        "`[stabledge] SANDBOX_NETWORK_OFFLINE` 开头。脚本因此连不上网时，按上表引导用户启用或修复。\n",
        "| `SKILL_SCRIPT_SANDBOX_UNAVAILABLE` | 系统沙箱当前不可用（找不到 `/usr/bin/sandbox-exec`，或本次的联网代理没起来） | "
        "重启应用后重试；仍不行就打包日志 |\n"
        "\n"
        "- 脚本在沙箱里只能读写本次的项目目录、Skill 快照和临时目录；要处理别处的文件，先把文件放进项目。\n",
    ),
    (
        "stabledge/references/troubleshooting-tools-sandbox.md",
        "文件在受保护目录或直接放在盘符根下，只能静态预览。",
        "文件在受保护目录或直接放在磁盘根目录（`/`）下，只能静态预览。",
    ),
    (
        "stabledge/references/troubleshooting-tools-sandbox.md",
        "可执行文件和脚本不能直接用系统程序打开，可以在资源管理器中查看。",
        "可执行文件和脚本不能直接用系统程序打开，可以在访达中查看。",
    ),
    (
        "stabledge/references/troubleshooting-tools-sandbox.md",
        "| `GIT_OPS_AUTH_FAILED` | 远端认证失败，检查 SSH 密钥或凭据管理器 |",
        "| `GIT_OPS_AUTH_FAILED` | 远端认证失败，检查 SSH 密钥，或钥匙串里该代码托管网站保存的密码 / 令牌 |",
    ),
    # ---------- plugin-creator/delivery-troubleshooting.md ----------
    # 插件开发手册本身要讲 Windows 插件（platforms、AppContainer 等），整份不进残留扫描，只改「本机」相关的两处。
    # 受保护目录依据 `src-tauri/src/security/plugin_pack_scope.rs::protected_roots`：应用数据目录、资源目录、
    # 可执行文件所在目录；`%WINDIR%` 等环境变量在 macOS 上不存在。
    (
        "plugin-creator/delivery-troubleshooting.md",
        "但都不能落在应用数据目录、应用资源目录、应用程序\n"
        "   所在目录、`%WINDIR%`、`%ProgramFiles%`、`%ProgramFiles(x86)%` 之下。",
        "但都不能落在应用数据目录（`~/Library/Application Support`\n"
        "   下 StablEdge 自己的目录）、应用包里的 `StablEdge.app/Contents/Resources` 和 `StablEdge.app/Contents/MacOS`\n"
        "   之下。",
    ),
    (
        "plugin-creator/delivery-troubleshooting.md",
        "- 在资源管理器里双击 `.seplugin`（应用注册了这个扩展名）；",
        "- 在访达中双击 `.seplugin`（应用注册了这个扩展名）；",
    ),
)

# 改写后不应再出现的 Windows 专属内容。命中即构建失败：要么补一条 OVERLAYS，要么确认是两平台通用后加进
# `_ALLOWED_CONTEXTS`。不分大小写。
WINDOWS_ONLY_PATTERNS: tuple[str, ...] = (
    r"%APPDATA%",
    r"%LOCALAPPDATA%",
    r"AppData",
    r"PowerShell",
    r"命令提示符",
    r"\bCMD\b",
    r"WebView2",
    r"系统 Edge",
    r"本机 Edge",
    r"Git Bash",
    r"Git for Windows",
    r"\bUAC\b",
    r"WFP",
    r"Windows 沙盒",
    r"Windows 沙箱",
    r"Program Files",
    r"资源管理器",
    r"任务栏",
    r"开始菜单",
    r"Alt\s*\+\s*F4",
    r"Ctrl\s*\+?\s*[A-Z]\b",
    r"Ctrl\s*\+\s*点击",
    r"按住 Ctrl",
    r"凭据管理器",
    r"杀毒软件",
    r"盘符",
    r"\.exe\b",
    r"注册表",
    r"重启并更新",
    r"Windows",
)

# 两平台都成立的 Windows 字样（按整句片段放行）。
_ALLOWED_CONTEXTS: tuple[str, ...] = (
    # 远端 SSH 主机可以是 Windows；这是对端系统，不是本机。
    "远端 Windows 主机上的 PowerShell",
    # 「数据与存储 › 导出与找回」里 Skill 注册表是应用内概念，不是 Windows 注册表。
    "Skill 文件复制后注册表几秒内自动刷新",
    # 本文件自己写的「mac 上没有这一页」，用来回答用户照着 Windows 教程找不到入口的问题。
    "没有「默认终端」「Windows 沙盒联网」两页",
    "macOS 版没有「Windows 沙盒联网」页",
)


def overlay_text(rel_path: str, text: str) -> str:
    """对单个文件套用全部改写条目；锚点不是恰好一次时抛 `OverlayError`。"""
    for target, anchor, replacement in OVERLAYS:
        if target != rel_path:
            continue
        count = text.count(anchor)
        if count != 1:
            raise OverlayError(
                f"{rel_path}: 锚点出现 {count} 次（应为 1）。domode 改了这段原文，"
                f"按新原文更新 macos_skill_overlay.OVERLAYS：{anchor[:60]!r}"
            )
        text = text.replace(anchor, replacement)
    return text


def find_windows_only_text(text: str) -> list[str]:
    """返回 `text` 里残留的 Windows 专属片段（已放行的上下文先剔除）。"""
    scrubbed = text
    for allowed in _ALLOWED_CONTEXTS:
        scrubbed = scrubbed.replace(allowed, "")
    hits: list[str] = []
    for line in scrubbed.splitlines():
        for pattern in WINDOWS_ONLY_PATTERNS:
            if re.search(pattern, line, flags=re.IGNORECASE):
                hits.append(line.strip())
                break
    return hits


def overlay_targets() -> list[str]:
    """有改写条目的文件，按首次出现顺序。"""
    seen: list[str] = []
    for target, _, _ in OVERLAYS:
        if target not in seen:
            seen.append(target)
    return seen


def apply_macos_overlay(skills_root: Path) -> list[str]:
    """就地改写 `skills_root`（内置 Skill 暂存目录）下的文件，返回改过的相对路径。

    还会扫描 `stabledge` 手册的全部 Markdown，残留 Windows 专属内容时抛 `OverlayError`。
    plugin-creator 只做定点改写、不扫描：插件开发手册要讲 Windows 插件（platforms、AppContainer 等）。
    """
    changed: list[str] = []
    for rel_path in overlay_targets():
        path = skills_root / rel_path
        if not path.is_file():
            raise OverlayError(f"{rel_path}: 文件不存在（domode 改了手册结构？）")
        original = path.read_text(encoding="utf-8")
        updated = overlay_text(rel_path, original)
        if updated != original:
            path.write_text(updated, encoding="utf-8")
            changed.append(rel_path)
    leftovers: list[str] = []
    for md in sorted((skills_root / "stabledge").rglob("*.md")):
        for hit in find_windows_only_text(md.read_text(encoding="utf-8")):
            leftovers.append(f"{md.relative_to(skills_root).as_posix()}: {hit[:120]}")
    if leftovers:
        raise OverlayError("stabledge 手册仍有 Windows 专属内容：\n" + "\n".join(leftovers))
    return changed
