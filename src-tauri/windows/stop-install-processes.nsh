; 安装 / 卸载前释放 $INSTDIR：调用 stop-install-processes.ps1 结束占用进程并复查，
; 超时仍有占用时让用户重试或取消，而不是在解包中途弹「Error opening file for writing」。
; 正式版 hooks.nsi 与内部版 hooks.internal.nsi 共用本文件。

!define /ifndef STABLEDGE_STOP_SCRIPT "${__FILEDIR__}\stop-install-processes.ps1"
!define /ifndef STABLEDGE_STOP_SCRIPT_NAME "stop-install-processes.ps1"
!define /ifndef STABLEDGE_STOP_REPORT_NAME "stop-install-processes.txt"

; 32 位安装器里 $SYSDIR 被重定向到 SysWOW64，要经 Sysnative 才能拿到 64 位 PowerShell。
!define /ifndef STABLEDGE_PS64 "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
!define /ifndef STABLEDGE_PS_NATIVE "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"

!macro StopInstallDirProcesses
  Push $R7
  Push $R8
  Push $R9
  InitPluginsDir
  File "/oname=$PLUGINSDIR\${STABLEDGE_STOP_SCRIPT_NAME}" "${STABLEDGE_STOP_SCRIPT}"
  StrCpy $R9 "${STABLEDGE_PS64}"
  IfFileExists "$R9" +2 0
    StrCpy $R9 "${STABLEDGE_PS_NATIVE}"

  stabledge_stop_retry:
  Delete "$PLUGINSDIR\${STABLEDGE_STOP_REPORT_NAME}"
  nsExec::ExecToLog '"$R9" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\${STABLEDGE_STOP_SCRIPT_NAME}" -InstallDir "$INSTDIR" -ReportPath "$PLUGINSDIR\${STABLEDGE_STOP_REPORT_NAME}"'
  Pop $R8
  ; 0 = 已释放；"error" = PowerShell 起不来，退回 NSIS 自带的文件占用提示，不阻断安装。
  StrCmp $R8 "0" stabledge_stop_done
  StrCmp $R8 "error" stabledge_stop_done

  StrCpy $R7 ""
  ClearErrors
  FileOpen $R8 "$PLUGINSDIR\${STABLEDGE_STOP_REPORT_NAME}" r
  IfErrors +3 0
    FileRead $R8 $R7
    FileClose $R8
  MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "以下进程仍在占用安装目录，请关闭后点「重试」：$\r$\n$R7$\r$\n$\r$\nThese processes are still using the install folder. Close them and click Retry:$\r$\n$R7" /SD IDCANCEL IDRETRY stabledge_stop_retry
  Pop $R9
  Pop $R8
  Pop $R7
  Abort

  stabledge_stop_done:
  Pop $R9
  Pop $R8
  Pop $R7
!macroend
