; 覆盖安装 / 卸载前必须先释放本目录下的自带进程句柄。
; `node.exe` / `python.exe` 只按 `$INSTDIR` 路径杀，不按映像名全局杀。
!include "${__FILEDIR__}\stop-install-processes.nsh"
; 卸载时的数据清理（ss / 数据根 / 系统凭据 / 随包 WT / 终端版的 WT fragment）与路径校验，正式版与内部版共用。
!include "${__FILEDIR__}\uninstall-purge.nsh"

!macro KillBundledAppProcesses
  nsExec::Exec 'taskkill /F /IM StablEdge.exe'
  nsExec::Exec 'taskkill /F /IM agent-desktop.exe'
  nsExec::Exec 'taskkill /F /IM StableIsland.exe'
  nsExec::Exec 'taskkill /F /IM agent-sidecar.exe'
  nsExec::Exec 'taskkill /F /IM agent-sidecar-x86_64-pc-windows-msvc.exe'
  nsExec::Exec 'taskkill /F /IM channel-connector.exe'
  nsExec::Exec 'taskkill /F /IM channel-connector-x86_64-pc-windows-msvc.exe'
  nsExec::Exec 'taskkill /F /IM stabledge-wfp-helper.exe'
  !insertmacro StopInstallDirProcesses
!macroend

; 0.3.6 以前 codegen 辅助程序是宿主 crate 的自动 bin，被 bundler 装进了安装根；之后改成
; autobins=false 不再打包，可覆盖安装不删旧文件，于是一直留着（没签名，智能应用控制会拦）。
; 只按安装目录下的精确文件名删，不用通配符。卸载时也删：Tauri 卸载只删自己装的文件，留着它们
; 安装目录就删不掉。check-bundle-pe.mjs 检查两处都删了、安装清单里也没有它们。
!macro StablEdgeRemoveLegacyBins
  Delete "$INSTDIR\codegen_commands.exe"
  Delete "$INSTDIR\codegen_ipc_constants.exe"
!macroend

; 覆盖安装换了图标后，资源管理器仍用缓存里的旧图（快捷方式图标还是旧的），装完发一次
; SHCNE_ASSOCCHANGED 让它重读；只发通知，不删图标缓存文件，不重启资源管理器。
!define STABLEDGE_SHCNE_ASSOCCHANGED 0x08000000
!define STABLEDGE_SHCNF_IDLIST 0

; ── 主题包 .sdt 的资源管理器扩展（stabledge_theme_shell.dll，设计见 src-tauri/theme-shell）──
; - 只按用户写 HKCU；只注册 ShellEx 处理器，不改 .sdt 的默认打开方式；不设 DisableProcessIsolation
;   （缩略图留在 dllhost 隔离进程里跑）。内部版 hooks.internal.nsi 不注册。
; - CLSID 必须和 theme-shell/src/constants.rs 一致；ProgID 必须和 tauri.conf.json 里 .sdt 的
;   fileAssociations.name 一致（Tauri 模板拿它当 ProgID）。两处都由 check-bundle-theme-shell 的测试比对。
; - 悬停提示跑在 explorer 进程内，按回退规则可以整段不注册：编译时传 /DSTABLEDGE_THEME_SHELL_INFOTIP=0。
!define STABLEDGE_THEME_SHELL_DLL "stabledge_theme_shell.dll"
!define STABLEDGE_THEME_SHELL_DLL_OLD "stabledge_theme_shell.dll.old"
!define STABLEDGE_THEME_SHELL_DLL_OLD2 "stabledge_theme_shell.dll.old2"
!define STABLEDGE_THEME_ICON "sdt.ico"
!define STABLEDGE_CLASSES_KEY "Software\Classes"
!define STABLEDGE_THEME_EXT_KEY "Software\Classes\.sdt"
!define STABLEDGE_THEME_PROGID "StablEdge Theme"
!define STABLEDGE_THEME_SHELL_THUMB_CLSID "{799DD6F3-0F7F-487D-9BB3-BEDDE4A5E3E2}"
!define STABLEDGE_THEME_SHELL_INFOTIP_CLSID "{197C930B-95EF-4A4A-BBF4-E15BB2030D73}"
!define STABLEDGE_THEME_SHELL_THUMB_NAME "StablEdge Theme Thumbnail Provider"
!define STABLEDGE_THEME_SHELL_INFOTIP_NAME "StablEdge Theme InfoTip"
; ShellEx 下的子键名就是接口 IID：IThumbnailProvider / IQueryInfo。
!define STABLEDGE_SHELLEX_THUMBNAIL "{e357fccd-a995-4576-b01f-234630154e96}"
!define STABLEDGE_SHELLEX_INFOTIP "{00021500-0000-0000-C000-000000000046}"
!define STABLEDGE_THEME_SHELL_THREADING "Apartment"
; DLL 每次现读的止血开关在 HKCU\Software\<产品名>\ThemeShell（用户自己写，安装包不写）。
!define STABLEDGE_THEME_SHELL_SETTINGS_LEAF "ThemeShell"
; 0.4.6 回退（桌面审定规则）：悬停提示的实测没在期限内做完，v1 只注册缩略图，DLL 里的悬停代码保留不注册。
!define /ifndef STABLEDGE_THEME_SHELL_INFOTIP 0

; 覆盖更新：DLL 被资源管理器 / dllhost 加载着时删不掉也覆盖不了，但可以改名。先清上次留下的
; .old / .old2，再删 DLL，删不掉就改名让出原文件名，后面的 File 才写得进新文件；上次的 .old 也还被占着
; 时退到 .old2。改名后的文件由主程序下次启动时清掉（theme::shell_leftover）。
!macro StablEdgeThemeShellRetireDll
  Delete "$INSTDIR\${STABLEDGE_THEME_SHELL_DLL_OLD}"
  Delete "$INSTDIR\${STABLEDGE_THEME_SHELL_DLL_OLD2}"
  ClearErrors
  Delete "$INSTDIR\${STABLEDGE_THEME_SHELL_DLL}"
  ${If} ${Errors}
    ClearErrors
    Rename "$INSTDIR\${STABLEDGE_THEME_SHELL_DLL}" "$INSTDIR\${STABLEDGE_THEME_SHELL_DLL_OLD}"
    ${If} ${Errors}
      Rename "$INSTDIR\${STABLEDGE_THEME_SHELL_DLL}" "$INSTDIR\${STABLEDGE_THEME_SHELL_DLL_OLD2}"
    ${EndIf}
  ${EndIf}
!macroend

; 一个 COM 类：HKCU 下的 CLSID（InprocServer32 = 安装目录里的 DLL，Apartment）加 .sdt\ShellEx 里的处理器登记。
!macro StablEdgeRegisterThemeShellClass THEME_CLSID THEME_SHELLEX THEME_CLASS_NAME
  WriteRegStr HKCU "${STABLEDGE_CLASSES_KEY}\CLSID\${THEME_CLSID}" "" "${THEME_CLASS_NAME}"
  WriteRegStr HKCU "${STABLEDGE_CLASSES_KEY}\CLSID\${THEME_CLSID}\InprocServer32" "" "$INSTDIR\${STABLEDGE_THEME_SHELL_DLL}"
  WriteRegStr HKCU "${STABLEDGE_CLASSES_KEY}\CLSID\${THEME_CLSID}\InprocServer32" "ThreadingModel" "${STABLEDGE_THEME_SHELL_THREADING}"
  WriteRegStr HKCU "${STABLEDGE_THEME_EXT_KEY}\ShellEx\${THEME_SHELLEX}" "" "${THEME_CLSID}"
!macroend

; 悬停提示单独一个宏：回退时只改 STABLEDGE_THEME_SHELL_INFOTIP，缩略图不受影响。
!macro StablEdgeRegisterThemeShellInfoTip
  !insertmacro StablEdgeRegisterThemeShellClass ${STABLEDGE_THEME_SHELL_INFOTIP_CLSID} ${STABLEDGE_SHELLEX_INFOTIP} "${STABLEDGE_THEME_SHELL_INFOTIP_NAME}"
!macroend

; 关掉悬停提示的包覆盖安装时，把旧版注册过的悬停键清掉。
!macro StablEdgeUnregisterThemeShellInfoTip
  DeleteRegKey HKCU "${STABLEDGE_THEME_EXT_KEY}\ShellEx\${STABLEDGE_SHELLEX_INFOTIP}"
  DeleteRegKey HKCU "${STABLEDGE_CLASSES_KEY}\CLSID\${STABLEDGE_THEME_SHELL_INFOTIP_CLSID}"
!macroend

; 装完写注册。DefaultIcon 写在 Tauri 模板建的 ProgID 下，覆盖模板默认的「主程序 exe,0」图标；
; 文件不在就不写，免得指向不存在的 DLL。调用方随后发 SHCNE_ASSOCCHANGED。
!macro StablEdgeRegisterThemeShell
  ${If} ${FileExists} "$INSTDIR\${STABLEDGE_THEME_ICON}"
    WriteRegStr HKCU "${STABLEDGE_CLASSES_KEY}\${STABLEDGE_THEME_PROGID}\DefaultIcon" "" "$INSTDIR\${STABLEDGE_THEME_ICON},0"
  ${EndIf}
  ${If} ${FileExists} "$INSTDIR\${STABLEDGE_THEME_SHELL_DLL}"
    !insertmacro StablEdgeRegisterThemeShellClass ${STABLEDGE_THEME_SHELL_THUMB_CLSID} ${STABLEDGE_SHELLEX_THUMBNAIL} "${STABLEDGE_THEME_SHELL_THUMB_NAME}"
    !if ${STABLEDGE_THEME_SHELL_INFOTIP} == 1
      !insertmacro StablEdgeRegisterThemeShellInfoTip
    !else
      !insertmacro StablEdgeUnregisterThemeShellInfoTip
    !endif
  ${EndIf}
!macroend

; 卸载（不是升级时）：删两组键和 DefaultIcon，只删自己写的子键；止血开关是用户写的偏好，
; 勾了「删除应用数据」才删。先发通知让资源管理器放手，DLL 仍被 explorer / dllhost 占着时
; Delete /REBOOTOK 走 MoveFileEx + MOVEFILE_DELAY_UNTIL_REBOOT，重启后删。升级时新包会重写注册，这里不动。
!macro StablEdgeUnregisterThemeShell
  ${If} $UpdateMode <> 1
    DeleteRegKey HKCU "${STABLEDGE_THEME_EXT_KEY}\ShellEx\${STABLEDGE_SHELLEX_THUMBNAIL}"
    DeleteRegKey HKCU "${STABLEDGE_THEME_EXT_KEY}\ShellEx\${STABLEDGE_SHELLEX_INFOTIP}"
    DeleteRegKey /ifempty HKCU "${STABLEDGE_THEME_EXT_KEY}\ShellEx"
    DeleteRegKey HKCU "${STABLEDGE_CLASSES_KEY}\CLSID\${STABLEDGE_THEME_SHELL_THUMB_CLSID}"
    DeleteRegKey HKCU "${STABLEDGE_CLASSES_KEY}\CLSID\${STABLEDGE_THEME_SHELL_INFOTIP_CLSID}"
    DeleteRegKey HKCU "${STABLEDGE_CLASSES_KEY}\${STABLEDGE_THEME_PROGID}\DefaultIcon"
    ${If} $DeleteAppDataCheckboxState = 1
      DeleteRegKey HKCU "Software\${PRODUCTNAME}\${STABLEDGE_THEME_SHELL_SETTINGS_LEAF}"
    ${EndIf}
    System::Call 'shell32::SHChangeNotify(i ${STABLEDGE_SHCNE_ASSOCCHANGED}, i ${STABLEDGE_SHCNF_IDLIST}, p 0, p 0)'
    Delete /REBOOTOK "$INSTDIR\${STABLEDGE_THEME_SHELL_DLL}"
    Delete /REBOOTOK "$INSTDIR\${STABLEDGE_THEME_SHELL_DLL_OLD}"
    Delete /REBOOTOK "$INSTDIR\${STABLEDGE_THEME_SHELL_DLL_OLD2}"
  ${EndIf}
!macroend

; Q-316/318：命令行小程序 `bin\se.exe`（se acp / exec；用户 12-16 定名），旧名 `bin\stabledge.exe` 是同一个
; exe 的第二份，0.4.7、0.4.8 带，0.4.9 删（删时把它加进 StablEdgeRemoveLegacyBins）。PATH 里登记的是
; `$INSTDIR\bin` 这个目录，两个名字一起生效，改名不动 PATH 条目。只有正式版（含 Win10 版、客户自部署，
; 同一个包）把它加进当前用户 PATH；Internal 用自己的 hooks，不调 __path。
; 改 PATH 交给小程序自己做（读写 HKCU\Environment 并广播 WM_SETTINGCHANGE）：NSIS 字符串上限 1024，
; 长 PATH 会被截断，模板也没有 EnVar 插件。失败不阻断安装、卸载（ExecToLog 只记日志）。
; 已经开着的终端和 IDE 要重开才看得到新 PATH（发版说明里写）。
!macro StablEdgeCliPathAdd
  IfFileExists "$INSTDIR\bin\se.exe" 0 +2
    nsExec::ExecToLog '"$INSTDIR\bin\se.exe" __path add "$INSTDIR\bin"'
!macroend

; 卸载时在删文件之前撤掉 PATH 里的 `$INSTDIR\bin`。升级时旧版撤、新版 POSTINSTALL 再加，结果不变。
; 没有 se.exe 时退回旧名：0.4.6 装的目录里只有 stabledge.exe。
!macro StablEdgeCliPathRemove
  ${If} ${FileExists} "$INSTDIR\bin\se.exe"
    nsExec::ExecToLog '"$INSTDIR\bin\se.exe" __path remove "$INSTDIR\bin"'
  ${ElseIf} ${FileExists} "$INSTDIR\bin\stabledge.exe"
    nsExec::ExecToLog '"$INSTDIR\bin\stabledge.exe" __path remove "$INSTDIR\bin"'
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREINSTALL
  IfFileExists "$INSTDIR\stabledge-wfp-helper.exe" 0 +2
    nsExec::ExecToLog '"$INSTDIR\stabledge-wfp-helper.exe" --uninstall-service'
  !insertmacro KillBundledAppProcesses
  !insertmacro StablEdgeThemeShellRetireDll
  Delete "$INSTDIR\agent-sidecar.exe"
  Delete "$INSTDIR\agent-sidecar-x86_64-pc-windows-msvc.exe"
  !insertmacro StablEdgeRemoveLegacyBins
  ; 随包 skill-runtime\ 整目录重置，不留旧版嵌套包（理由见 uninstall-purge.nsh 的宏注释）。
  !insertmacro StablEdgeResetBundledSkillRuntime
!macroend

; 补记安装语言（A1）：MUI 只在有界面的安装流程里写这个值，外壳一律用 `/S` 调内核，静默
; 安装从不写，卸载器 un.onInit 的 MUI_UNGETLANGUAGE 读不到就弹语言选择框。
; 位置直接取模板的 MUI_LANGDLL_REGISTRY_*（HKCU\${MANUPRODUCTKEY}\Installer Language），与
; 卸载器读的、勾选「删除应用数据」时模板删的是同一处；不加条件，界面安装重写同一个值无害。
!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr ${MUI_LANGDLL_REGISTRY_ROOT} "${MUI_LANGDLL_REGISTRY_KEY}" "${MUI_LANGDLL_REGISTRY_VALUENAME}" $LANGUAGE
  !insertmacro StablEdgeRegisterThemeShell
  !insertmacro StablEdgeCliPathAdd
  System::Call 'shell32::SHChangeNotify(i ${STABLEDGE_SHCNE_ASSOCCHANGED}, i ${STABLEDGE_SHCNF_IDLIST}, p 0, p 0)'
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  IfFileExists "$INSTDIR\stabledge-wfp-helper.exe" 0 +2
    nsExec::ExecToLog '"$INSTDIR\stabledge-wfp-helper.exe" --uninstall-service'
  !insertmacro KillBundledAppProcesses
  ; 进程都已结束、主程序还在：不是升级就撤掉脚本沙箱铺在工作区上的持久授权（与勾选无关）。
  !insertmacro StablEdgeCleanupSandboxGrants
  ; 勾了「删除应用数据」且不是升级时按 keyring 服务名删凭据。
  !insertmacro StablEdgePurgeCredentials
  !insertmacro StablEdgeRemoveLegacyBins
  !insertmacro StablEdgeUnregisterThemeShell
  !insertmacro StablEdgeCliPathRemove
!macroend

; 卸载后清理（Q-94 / Q-107 甲），规则见 uninstall-purge.nsh：升级什么都不删；否则清
; `<本机应用目录>\ss`，勾了「删除应用数据」再删数据根 `$APPDATA\${PRODUCTNAME}`。
; - Tauri 自带的勾选项只删 `$APPDATA\${BUNDLEID}` / `$LOCALAPPDATA\${BUNDLEID}`，碰不到这两处。
; - 目录名取 `${PRODUCTNAME}`：正式版 "StablEdge"、内部版 "StablEdge Internal"，与宿主
;   `storage::data_root::DATA_DIR_NAME` 一致，不写死。
; - 宿主与 sidecar 已在 PREUNINSTALL 结束，句柄都已放掉。快照里不含链接（构建时拒绝）。
; - 不是升级时再整个删掉安装目录下的随包 Windows Terminal（`wt\`，含它运行时写的 settings\）。
;   WT 的 WindowsTerminal.exe / OpenConsole.exe 在 KillBundledAppProcesses 里由
;   StopInstallDirProcesses 按安装目录路径结束；不要把它们加进上面按映像名的 taskkill，
;   那样会连用户自己装的 Windows Terminal 一起杀掉。
; - 不是升级时再删终端版写给当前用户 Windows Terminal 的 profile fragment 目录
;   `$LOCALAPPDATA\Microsoft\Windows Terminal\Fragments\${PRODUCTNAME}`（与勾选无关），
;   免得 WT 下拉菜单里留着指向已删除 exe 的 profile。
; - 不是升级时再撤纯终端宿主登记的通知身份（HKCU AUMID 键与开始菜单 `${PRODUCTNAME} Terminal.lnk`，
;   与勾选无关），免得系统通知设置里留着已卸载的「StablEdge 终端版」。
; - 不是升级时再删纯终端宿主的开机自启项 `${PRODUCTNAME}TerminalHost`（支10b N22，与勾选无关）。
!macro NSIS_HOOK_POSTUNINSTALL
  !insertmacro StablEdgePostUninstallPurge
  !insertmacro StablEdgeRemoveBundledTerminal
  !insertmacro StablEdgeRemoveWtFragment
  !insertmacro StablEdgeRemoveTerminalNotifyAumid
  !insertmacro StablEdgeRemoveTerminalHostAutostart
!macroend
