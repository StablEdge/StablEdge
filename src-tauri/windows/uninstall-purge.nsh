; 卸载时清理应用数据（Q-94 / Q-107 甲）。正式版 hooks.nsi 与内部版 hooks.internal.nsi 共用本文件。
;
; 三种情况，第一判断永远是「是否升级」：
; - 覆盖升级（$UpdateMode = 1）：什么都不删，ss、数据根、凭据全保留。应用内更新由
;   tauri-plugin-updater 以 `/UPDATE` 启动新安装包；新安装包在更新模式下不调旧卸载器，
;   真要调时也会给旧卸载器补上 `/UPDATE`，旧卸载器的 un.onInit 据此置 $UpdateMode = 1。
; - 主动卸载、没勾「删除应用数据」（含 /S、/P 静默卸载：勾选页不显示，勾选状态为空，按未勾处理）：
;   只清 `$LOCALAPPDATA\${PRODUCTNAME}\ss`（Skill 运行快照缓存，可重建），数据根与凭据保留。
; - 主动卸载、勾了：再删数据根 `$APPDATA\${PRODUCTNAME}`；凭据在 PREUNINSTALL 里由主程序
;   `--purge-credentials` 按 keyring 服务名精确删除（那时主程序还在 $INSTDIR）。
; - 只要不是升级（不论勾没勾）：PREUNINSTALL 里先由主程序 `--cleanup-sandbox-grants` 撤掉脚本沙箱
;   铺在用户工作区上的持久授权（那些 ACE 在用户自己的目录上，不属于应用数据；登记在数据根里，
;   要赶在数据根被删、主程序被删之前做）。
; - 只要不是升级（不论勾没勾）：POSTUNINSTALL 里删安装目录下的随包 WT（wt\），以及终端版写给当前用户
;   Windows Terminal 的 profile fragment 目录（Fragments\${PRODUCTNAME}）。
; 另有一个安装期的宏 StablEdgeResetBundledSkillRuntime（PREINSTALL 用）也放在这里，为的是和内部版共用
; 同一个路径校验宏，不另写一套。
;
; 删除路径只由「系统目录 + ${PRODUCTNAME} + 固定子目录名」拼出，删前经 StablEdgeResolvePurgePath
; 校验，不过就跳过并写一行日志；删除失败（文件被占用）也只写日志，不中断卸载。
; 校验规则与 scripts/check-uninstall-purge.mjs 的 resolvePurgePath 一一对应，改一处要同步另一处。

!include LogicLib.nsh

; 注意：Tauri 模板（installer.nsi L29）在 `!define PRODUCTNAME`（L35）与各 `Var`（L66、L402）
; 之前就 include 钩子文件，所以凡是用到 ${PRODUCTNAME}、$UpdateMode、$DeleteAppDataCheckboxState
; 的检查都只能写在宏体里（insertmacro 时才展开），不能写在文件顶层。

; 与宿主 uninstall::PURGE_CREDENTIALS_ARG 一致（check-uninstall-purge 校验）。
!define /ifndef STABLEDGE_PURGE_CREDENTIALS_ARG "--purge-credentials"
; 等主程序清凭据的上限（毫秒）；超时 nsExec 结束它，卸载照常继续。
!define /ifndef STABLEDGE_PURGE_CREDENTIALS_TIMEOUT_MS 30000
; 与宿主 uninstall::CLEANUP_SANDBOX_GRANTS_ARG 一致（check-uninstall-purge 校验）。
!define /ifndef STABLEDGE_CLEANUP_SANDBOX_GRANTS_ARG "--cleanup-sandbox-grants"
; 等主程序撤授权的上限（毫秒）：整个用户目录约 194 万对象要遍历 3～5 分钟，留足余量；
; 超时 nsExec 结束它，卸载照常继续（没撤完的用 icacls 手动清，见 NOTES.md）。
!define /ifndef STABLEDGE_CLEANUP_SANDBOX_GRANTS_TIMEOUT_MS 900000
; 与宿主 storage::data_root::SKILL_SNAPSHOT_DIR 一致（check-uninstall-purge 校验）。
!define /ifndef STABLEDGE_SNAPSHOT_DIR "ss"
; 盘符绝对路径根「X:\」的长度：基目录必须比它长。
!define /ifndef STABLEDGE_DRIVE_ROOT_LEN 3
; UNC 基目录（\\server\share\dir）至少要有的反斜杠数：挡住共享根。
!define /ifndef STABLEDGE_UNC_MIN_SEPARATORS 4
; 随包 Windows Terminal 便携版在安装目录下的子目录名：0.4.6 早期安装包装在这里，Q-296 起图形版
; 不再带，卸载时照旧清掉旧版留下的；与 tui-dist-lib.mjs 的 "resources/wt/": "wt/" 一致（check-release-wt 校验）。
!define /ifndef STABLEDGE_BUNDLED_TERMINAL_DIR "wt"
; 随包 Skill TypeScript 运行时（tsx / esbuild）在安装目录下的子目录名，与宿主
; runtime_bin::DIR_SKILL_RUNTIME、tauri.conf.json 的映射目标一致（scripts/skill-runtime-pin.test.mjs 校验）。
!define /ifndef STABLEDGE_SKILL_RUNTIME_DIR "skill-runtime"
; 终端版 stabledge-tui 写 Windows Terminal profile fragment 的基目录（当前用户），其下按
; ${PRODUCTNAME} 分子目录；只在这里写一处（check-uninstall-purge 校验原值）。
!define /ifndef STABLEDGE_WT_FRAGMENTS_BASE "$LOCALAPPDATA\Microsoft\Windows Terminal\Fragments"

Var SePurgePath    ; 校验通过的绝对路径；未通过为空
Var SePurgeReason  ; 未通过的原因（写日志用）
Var SePurgeExpect  ; 基目录之后应有的部分：DIR 或 DIR\LEAF
Var SePurgeFull
Var SePurgeText
Var SePurgeLen
Var SePurgeIdx
Var SePurgeChar
Var SePurgeSeps    ; 反斜杠个数
Var SePurgeOther   ; "/" 与 ":" 个数
Var SePurgeExit

; 扫描 TEXT：含 * ? 或 .. 时写 $SePurgeReason，并数出反斜杠与 "/" ":" 的个数。
; SEGMENT=1 表示 TEXT 必须是单独一段目录名：不能为空、不能是 "."、不能含任何分隔符。
!macro StablEdgeScanPurgeText TEXT SEGMENT
  StrCpy $SePurgeText "${TEXT}"
  StrLen $SePurgeLen $SePurgeText
  StrCpy $SePurgeIdx 0
  StrCpy $SePurgeSeps 0
  StrCpy $SePurgeOther 0
  ${DoWhile} $SePurgeIdx < $SePurgeLen
    StrCpy $SePurgeChar $SePurgeText 1 $SePurgeIdx
    ${If} $SePurgeChar == "*"
    ${OrIf} $SePurgeChar == "?"
      StrCpy $SePurgeReason "wildcard"
    ${ElseIf} $SePurgeChar == "\"
      IntOp $SePurgeSeps $SePurgeSeps + 1
    ${ElseIf} $SePurgeChar == "/"
    ${OrIf} $SePurgeChar == ":"
      IntOp $SePurgeOther $SePurgeOther + 1
    ${EndIf}
    StrCpy $SePurgeChar $SePurgeText 2 $SePurgeIdx
    ${If} $SePurgeChar == ".."
      StrCpy $SePurgeReason "dot-dot"
    ${EndIf}
    IntOp $SePurgeIdx $SePurgeIdx + 1
  ${Loop}
  !if "${SEGMENT}" == "1"
    ${If} $SePurgeText == ""
    ${OrIf} $SePurgeText == "."
      StrCpy $SePurgeReason "bad segment"
    ${EndIf}
    ${If} $SePurgeSeps <> 0
    ${OrIf} $SePurgeOther <> 0
      StrCpy $SePurgeReason "separator in segment"
    ${EndIf}
  !endif
!macroend

; 拼出并校验 BASE\DIR（LEAF 为空）或 BASE\DIR\LEAF。
; 通过时 $SePurgePath 为该绝对路径；否则 $SePurgePath 为空，$SePurgeReason 写原因。
; 防正式版 / 内部版互删：BASE 之后的部分必须**整段、大小写敏感**等于 DIR[\LEAF]，
; "StablEdge" 与 "StablEdge Internal" 长度就不同，不做前缀匹配。
!macro StablEdgeResolvePurgePath BASE DIR LEAF
  StrCpy $SePurgePath ""
  StrCpy $SePurgeReason ""
  ; 1. 基目录：非空、绝对路径、不是盘符根或共享根、不以分隔符结尾、不含通配符和 ..
  !insertmacro StablEdgeScanPurgeText "${BASE}" 0
  ${If} $SePurgeLen = 0
    StrCpy $SePurgeReason "base empty"
  ${EndIf}
  StrCpy $SePurgeChar $SePurgeText 1 -1
  ${If} $SePurgeChar == "\"
    StrCpy $SePurgeReason "base ends with separator"
  ${EndIf}
  StrCpy $SePurgeChar $SePurgeText 2
  ${If} $SePurgeChar == "\\"
    ${If} $SePurgeSeps < ${STABLEDGE_UNC_MIN_SEPARATORS}
      StrCpy $SePurgeReason "share root"
    ${EndIf}
  ${Else}
    StrCpy $SePurgeChar $SePurgeText 2 1
    ${If} $SePurgeChar != ":\"
      StrCpy $SePurgeReason "base not absolute"
    ${ElseIf} $SePurgeLen <= ${STABLEDGE_DRIVE_ROOT_LEN}
      StrCpy $SePurgeReason "drive root"
    ${EndIf}
  ${EndIf}
  ; 2. 产品目录名与子目录名：各自是完整的一段
  !insertmacro StablEdgeScanPurgeText "${DIR}" 1
  StrCpy $SePurgeExpect "${DIR}"
  !if "${LEAF}" != ""
    !insertmacro StablEdgeScanPurgeText "${LEAF}" 1
    StrCpy $SePurgeExpect "${DIR}\${LEAF}"
  !endif
  ; 3. 拼好后复核：整条路径不含通配符和 ..，在 BASE\ 之下，BASE\ 之后整段等于 DIR[\LEAF]
  ${If} $SePurgeReason == ""
    StrCpy $SePurgeFull "${BASE}\$SePurgeExpect"
    !insertmacro StablEdgeScanPurgeText "$SePurgeFull" 0
    StrLen $SePurgeLen "${BASE}\"
    StrCpy $SePurgeText $SePurgeFull $SePurgeLen
    ${IfNot} $SePurgeText S== "${BASE}\"
      StrCpy $SePurgeReason "outside base"
    ${EndIf}
    StrCpy $SePurgeText $SePurgeFull "" $SePurgeLen
    ${IfNot} $SePurgeText S== $SePurgeExpect
      StrCpy $SePurgeReason "suffix mismatch"
    ${EndIf}
  ${EndIf}
  ${If} $SePurgeReason == ""
    StrCpy $SePurgePath $SePurgeFull
  ${EndIf}
!macroend

; 校验后递归删除 BASE\DIR[\LEAF]。校验不过、目录不存在都只记日志；删不干净（文件被占用）
; 同样只记一行日志，不重试、不弹窗、不中断卸载。
!macro StablEdgePurgeTree BASE DIR LEAF
  !insertmacro StablEdgeResolvePurgePath "${BASE}" "${DIR}" "${LEAF}"
  ${If} $SePurgePath == ""
    DetailPrint "StablEdge purge skipped (${DIR} ${LEAF}): $SePurgeReason"
  ${ElseIf} ${FileExists} "$SePurgePath\*.*"
    ClearErrors
    RMDir /r "$SePurgePath"
    ${If} ${Errors}
      DetailPrint "StablEdge purge incomplete (files in use): $SePurgePath"
    ${EndIf}
  ${Else}
    DetailPrint "StablEdge purge: not found $SePurgePath"
  ${EndIf}
!macroend

; 校验后非递归删除 BASE\DIR：目录空了才删。
!macro StablEdgeRemoveDirIfEmpty BASE DIR
  !insertmacro StablEdgeResolvePurgePath "${BASE}" "${DIR}" ""
  ${If} $SePurgePath != ""
    RMDir "$SePurgePath"
  ${EndIf}
!macroend

; NSIS_HOOK_PREUNINSTALL 用：勾了「删除应用数据」且不是升级时，让主程序按 keyring 服务名
; 精确删除本产品凭据。要在模板删除主程序之前、本产品进程都已结束之后调用。
!macro StablEdgePurgeCredentials
  ${If} $UpdateMode = 1
    DetailPrint "StablEdge: update mode, credentials kept"
  ${ElseIf} $DeleteAppDataCheckboxState = 1
    ${If} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
      nsExec::ExecToLog /TIMEOUT=${STABLEDGE_PURGE_CREDENTIALS_TIMEOUT_MS} '"$INSTDIR\${MAINBINARYNAME}.exe" ${STABLEDGE_PURGE_CREDENTIALS_ARG}'
      Pop $SePurgeExit
      ${If} $SePurgeExit != "0"
        DetailPrint "StablEdge credential purge did not finish: $SePurgeExit"
      ${EndIf}
    ${Else}
      DetailPrint "StablEdge credential purge skipped: main program missing"
    ${EndIf}
  ${EndIf}
!macroend

; NSIS_HOOK_PREUNINSTALL 用：不是升级就让主程序撤掉脚本沙箱的持久授权、删 AppContainer profile。
; 与勾选无关：留下的 ACE 在用户工作区上，卸载后再没有程序能按登记清。要在本产品进程都已结束之后、
; 清凭据之前（都要主程序还在 $INSTDIR）调用；失败或超时只记日志，不中断卸载。
!macro StablEdgeCleanupSandboxGrants
  ${If} $UpdateMode = 1
    DetailPrint "StablEdge: update mode, sandbox grants kept"
  ${ElseIf} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
    nsExec::ExecToLog /TIMEOUT=${STABLEDGE_CLEANUP_SANDBOX_GRANTS_TIMEOUT_MS} '"$INSTDIR\${MAINBINARYNAME}.exe" ${STABLEDGE_CLEANUP_SANDBOX_GRANTS_ARG}'
    Pop $SePurgeExit
    ${If} $SePurgeExit != "0"
      DetailPrint "StablEdge sandbox grant cleanup did not finish: $SePurgeExit"
    ${EndIf}
  ${Else}
    DetailPrint "StablEdge sandbox grant cleanup skipped: main program missing"
  ${EndIf}
!macroend

; NSIS_HOOK_POSTUNINSTALL 用：升级什么都不删；否则清 ss，勾了再删数据根。
!macro StablEdgePostUninstallPurge
  !ifndef PRODUCTNAME
    !error "PRODUCTNAME is not defined"
  !endif
  !if "${PRODUCTNAME}" == ""
    !error "PRODUCTNAME is empty"
  !endif
  ${If} $UpdateMode = 1
    DetailPrint "StablEdge: update mode, app data kept"
  ${Else}
    SetShellVarContext current
    !insertmacro StablEdgePurgeTree "$LOCALAPPDATA" "${PRODUCTNAME}" "${STABLEDGE_SNAPSHOT_DIR}"
    !insertmacro StablEdgeRemoveDirIfEmpty "$LOCALAPPDATA" "${PRODUCTNAME}"
    ${If} $DeleteAppDataCheckboxState = 1
      !insertmacro StablEdgePurgeTree "$APPDATA" "${PRODUCTNAME}" ""
    ${EndIf}
  ${EndIf}
!macroend

; NSIS_HOOK_POSTUNINSTALL 用：不是升级就整个删掉安装目录下的随包 Windows Terminal 便携版。
; 模板只删它自己装进去的文件；WT 便携模式运行时写在 wt\settings\ 下的设置与状态文件不在清单里，
; 不删的话 wt\ 会一直留在安装目录。升级时保留，用户在随包 WT 里改过的设置跟着新版本走。
; 这里删的是安装目录里的程序文件，不是应用数据：与「删除应用数据」勾选无关，不碰数据根。
; 基目录是 $INSTDIR，不走只认数据根的 StablEdgePurgeTree，但同样先经 StablEdgeResolvePurgePath
; 校验、判空后再删；WT 进程已在 PREUNINSTALL 按安装目录路径结束。
!macro StablEdgeRemoveBundledTerminal
  ${If} $UpdateMode = 1
    DetailPrint "StablEdge: update mode, bundled terminal kept"
  ${Else}
    !insertmacro StablEdgeResolvePurgePath "$INSTDIR" "${STABLEDGE_BUNDLED_TERMINAL_DIR}" ""
    ${If} $SePurgePath == ""
      DetailPrint "StablEdge bundled terminal cleanup skipped: $SePurgeReason"
    ${ElseIf} ${FileExists} "$SePurgePath\*.*"
      ClearErrors
      RMDir /r "$SePurgePath"
      ${If} ${Errors}
        DetailPrint "StablEdge bundled terminal cleanup incomplete (files in use): $SePurgePath"
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

; NSIS_HOOK_POSTUNINSTALL 用：不是升级就删掉终端版写给当前用户 Windows Terminal 的 profile fragment
; 目录 `Fragments\${PRODUCTNAME}`（stabledge-tui.json + stabledge.ico），否则 WT 下拉菜单里会一直留着
; 指向已删除 exe 的 profile。升级时保留。与「删除应用数据」勾选无关。只删本产品的子目录，
; 共用的 Fragments 目录不碰；只清当前用户的，其他用户写的留着。
!macro StablEdgeRemoveWtFragment
  ${If} $UpdateMode = 1
    DetailPrint "StablEdge: update mode, terminal profile fragment kept"
  ${Else}
    SetShellVarContext current
    !insertmacro StablEdgeResolvePurgePath "${STABLEDGE_WT_FRAGMENTS_BASE}" "${PRODUCTNAME}" ""
    ${If} $SePurgePath == ""
      DetailPrint "StablEdge terminal profile fragment cleanup skipped: $SePurgeReason"
    ${ElseIf} ${FileExists} "$SePurgePath\*.*"
      ClearErrors
      RMDir /r "$SePurgePath"
      ${If} ${Errors}
        DetailPrint "StablEdge terminal profile fragment cleanup incomplete: $SePurgePath"
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

; NSIS_HOOK_POSTUNINSTALL 用：不是升级就撤掉纯终端宿主 stabledge-host 给当前用户登记的通知身份
; （宿主 notify::os::aumid / shortcut）：HKCU 下 `AppUserModelId\${BUNDLEID}.terminal` 注册表项，
; 以及注册表写不进时退用的开始菜单快捷方式 `${PRODUCTNAME} Terminal.lnk`。不撤的话通知设置里
; 会一直留着「StablEdge 终端版」。只删这一个键和这一个文件，不碰别的；升级时保留（新版照用）。
; 与「删除应用数据」勾选无关。只清当前用户的，其他用户登记的留着（宿主 `--unregister` 可手动撤）。
!macro StablEdgeRemoveTerminalNotifyAumid
  ${If} $UpdateMode = 1
    DetailPrint "StablEdge: update mode, terminal notification identity kept"
  ${Else}
    SetShellVarContext current
    DeleteRegKey HKCU "Software\Classes\AppUserModelId\${BUNDLEID}.terminal"
    ${If} ${FileExists} "$SMPROGRAMS\${PRODUCTNAME} Terminal.lnk"
      ClearErrors
      Delete "$SMPROGRAMS\${PRODUCTNAME} Terminal.lnk"
      ${If} ${Errors}
        DetailPrint "StablEdge terminal notification shortcut cleanup incomplete"
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

; NSIS_HOOK_POSTUNINSTALL 用（方案 C 支10b N22）：不是升级就删掉纯终端宿主 stabledge-host 的开机自启项
; ——HKCU `Run` 与任务管理器 `StartupApproved\Run` 下的值 `${PRODUCTNAME}TerminalHost`（宿主
; `autostart::sides::terminal_host_run_value_name`，后缀常量 `TERMINAL_HOST_RUN_VALUE_SUFFIX`）。
; 图形版那一项 `${PRODUCTNAME}` 由 Tauri 卸载模板删，这里不碰。默认不写（按 Q-270 用户已定，用户在终端
; `/settings autostart on` 才写），没写过时删除是空操作。升级时保留（新版 exe 路径不变，照用）。
; 与「删除应用数据」勾选无关。只清当前用户的（宿主 `--unregister` 可手动撤）。
!macro StablEdgeRemoveTerminalHostAutostart
  ${If} $UpdateMode = 1
    DetailPrint "StablEdge: update mode, terminal host autostart kept"
  ${Else}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCTNAME}TerminalHost"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "${PRODUCTNAME}TerminalHost"
  ${EndIf}
!macroend

; NSIS_HOOK_PREINSTALL 用（安装期，不是卸载期）：铺文件之前，把安装目录下的随包 skill-runtime\
; （构建期按 lock 预装的 tsx / esbuild）整个删掉，再由本次安装重新铺一遍。
; 理由：覆盖升级时新安装包不调旧卸载器，旧版铺过、新版已经不带的文件会一直留着。这里留下的
; 恰好是 node_modules 里的嵌套包，比如旧版 tsx\node_modules\esbuild 和它的 esbuild.exe。Node
; 解析依赖时会先找到嵌套的那份，于是加载的是旧的、不是本次随包签名的 PE（Windows「智能应用控制」
; 会逐个验证）。这个目录完全归安装器所有，运行期不写，所以整目录重置不会丢用户数据，
; 升级和全新安装都照做。进程已由 KillBundledAppProcesses 按安装目录路径结束；删不掉
; （文件被占用）时只写日志，接着安装，新版文件照样覆盖上去。
!macro StablEdgeResetBundledSkillRuntime
  !insertmacro StablEdgeResolvePurgePath "$INSTDIR" "${STABLEDGE_SKILL_RUNTIME_DIR}" ""
  ${If} $SePurgePath == ""
    DetailPrint "StablEdge skill-runtime reset skipped: $SePurgeReason"
  ${ElseIf} ${FileExists} "$SePurgePath\*.*"
    ClearErrors
    RMDir /r "$SePurgePath"
    ${If} ${Errors}
      DetailPrint "StablEdge skill-runtime reset incomplete (files in use): $SePurgePath"
    ${EndIf}
  ${EndIf}
!macroend
