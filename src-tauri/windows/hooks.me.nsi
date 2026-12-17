; StablEdge Me installer hooks (me branch only).
; The team edition (StablEdge) or the internal build may be running side by side, so only
; processes holding $INSTDIR are stopped; killing by image name (as hooks.nsi does) is not allowed.
; Me ships without stabledge-wfp-helper, so there is no service to remove.
!include "${__FILEDIR__}\stop-install-processes.nsh"
; Uninstall data cleanup, shared with hooks.nsi. Paths are built from ${PRODUCTNAME}
; ("StablEdge Me"), so the team edition's data is never touched.
!include "${__FILEDIR__}\uninstall-purge.nsh"

!macro NSIS_HOOK_PREINSTALL
  !insertmacro StopInstallDirProcesses
  Delete "$INSTDIR\agent-sidecar-me.exe"
  Delete "$INSTDIR\agent-sidecar-me-x86_64-pc-windows-msvc.exe"
!macroend

; Explorer keeps the old icon in its cache after an upgrade; notify once (SHCNE_ASSOCCHANGED).
!define STABLEDGE_SHCNE_ASSOCCHANGED 0x08000000
!define STABLEDGE_SHCNF_IDLIST 0

; Record the installer language: silent installs never write it, and the uninstaller would
; otherwise show the language picker. Same key the template reads and purges.
!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr ${MUI_LANGDLL_REGISTRY_ROOT} "${MUI_LANGDLL_REGISTRY_KEY}" "${MUI_LANGDLL_REGISTRY_VALUENAME}" $LANGUAGE
  System::Call 'shell32::SHChangeNotify(i ${STABLEDGE_SHCNE_ASSOCCHANGED}, i ${STABLEDGE_SHCNF_IDLIST}, p 0, p 0)'
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro StopInstallDirProcesses
  ; Processes are gone and the main program is still present: revoke script sandbox grants
  ; (unless upgrading), then purge credentials if "delete app data" is checked.
  !insertmacro StablEdgeCleanupSandboxGrants
  !insertmacro StablEdgePurgeCredentials
!macroend

; Upgrade keeps everything; otherwise clear <local app dir>\ss, and the data root
; $APPDATA\${PRODUCTNAME} when "delete app data" is checked.
!macro NSIS_HOOK_POSTUNINSTALL
  !insertmacro StablEdgePostUninstallPurge
!macroend
