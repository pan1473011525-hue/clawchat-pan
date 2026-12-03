Unicode true
!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "WinVer.nsh"
!include "x64.nsh"

!define UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\ClawChatPan"
!define BUNDLE_MARKER "windows\bundle-id.txt"

Name "ClawChat"
OutFile "${OUTPUT}"
InstallDir "$LOCALAPPDATA\Programs\ClawChat"
RequestExecutionLevel user
SetCompressor /SOLID lzma
AllowSkipFiles off
VIProductVersion "${VERSION}.0"
VIAddVersionKey /LANG=1033 "ProductName" "ClawChat Pan"
VIAddVersionKey /LANG=1033 "FileDescription" "ClawChat Pan Setup"
VIAddVersionKey /LANG=1033 "LegalCopyright" "Lenka0605 and ClawChat Pan contributors"
VIAddVersionKey /LANG=1033 "FileVersion" "${VERSION}"
VIAddVersionKey /LANG=1033 "ProductVersion" "${VERSION}"

!define MUI_ICON "ClawChat.ico"
!define MUI_UNICON "ClawChat.ico"
!define MUI_FINISHPAGE_RUN "$INSTDIR\app\ClawChat.exe"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "SimpChinese"

LangString UnsupportedOS ${LANG_ENGLISH} "ClawChat requires a 64-bit Windows 10 or Windows 11 PC (Intel or AMD)."
LangString UnsupportedOS ${LANG_SIMPCHINESE} "ClawChat 需要 Intel 或 AMD 的 64 位 Windows 10 或 Windows 11 电脑。"
LangString SetupBusy ${LANG_ENGLISH} "ClawChat is starting or Setup is already in progress. Try again in a moment."
LangString SetupBusy ${LANG_SIMPCHINESE} "ClawChat 正在启动，或安装程序正在运行。请稍后重试。"
LangString AppRunning ${LANG_ENGLISH} "In ClawChat, choose Settings > General > Quit ClawChat, then run Setup again."
LangString AppRunning ${LANG_SIMPCHINESE} "请在 ClawChat 的「设置 → 通用」中点「退出 ClawChat」，然后重新运行安装程序。"
LangString DirectoryInUse ${LANG_ENGLISH} "The ClawChat installation directory contains another application. See $INSTDIR."
LangString DirectoryInUse ${LANG_SIMPCHINESE} "ClawChat 的安装目录已被占用。请检查 $INSTDIR。"
LangString DataInsideInstall ${LANG_ENGLISH} "Move the ClawChat data folder outside the installation path, then try again."
LangString DataInsideInstall ${LANG_SIMPCHINESE} "请先将 ClawChat 数据移到程序安装目录之外，再重新运行安装程序。"
LangString InstallFailed ${LANG_ENGLISH} "ClawChat could not be installed. Check the available disk space and try again."
LangString InstallFailed ${LANG_SIMPCHINESE} "ClawChat 安装失败。请检查剩余磁盘空间后重试。"
LangString UninstallFailed ${LANG_ENGLISH} "Some ClawChat program files could not be removed. Close ClawChat and run the uninstaller again."
LangString UninstallFailed ${LANG_SIMPCHINESE} "部分 ClawChat 程序文件无法删除。请退出 ClawChat 后重新卸载。"

Var SetupMutex
Var Stage

!macro Fail Message
  IfSilent +2
  MessageBox MB_OK|MB_ICONSTOP "$(${Message})"
  SetErrorLevel 2
  Abort
!macroend

!macro LockSetup
  System::Call 'kernel32::CreateMutexW(p 0, i 0, w "Local\ClawChatPan.Setup") p .r0'
  StrCpy $SetupMutex $0
  ${If} $SetupMutex P= 0
    !insertmacro Fail SetupBusy
  ${EndIf}
  System::Call 'kernel32::WaitForSingleObject(p $SetupMutex, i 1500) i .r0'
  ${If} $0 != 0
  ${AndIf} $0 != 128
    !insertmacro Fail SetupBusy
  ${EndIf}
!macroend

!macro UnlockSetup
  System::Call 'kernel32::ReleaseMutex(p $SetupMutex)'
  System::Call 'kernel32::CloseHandle(p $SetupMutex)'
!macroend

!macro CheckDataLocation
  ReadEnvStr $1 "CLAWCHAT_HOME"
  ${If} $1 != ""
    GetFullPathName $1 "$1"
    StrLen $2 "$INSTDIR\"
    StrCpy $3 "$1\" $2
    ${If} $3 == "$INSTDIR\"
      !insertmacro Fail DataInsideInstall
    ${EndIf}
  ${EndIf}
!macroend

!macro CheckPayload Directory
  # 拒绝被重定向到别处的程序根目录，尤其不能将其改名成待清理的旧版。
  System::Call 'kernel32::GetFileAttributesW(w "${Directory}") i .r2'
  ${If} $2 != -1
    IntOp $2 $2 & 0x400
    ${If} $2 != 0
      !insertmacro Fail DirectoryInUse
    ${EndIf}
  ${EndIf}
  ${If} ${FileExists} "${Directory}\."
  ${AndIfNot} ${FileExists} "${Directory}\${BUNDLE_MARKER}"
  ${AndIfNot} ${FileExists} "$INSTDIR\Uninstall.exe"
    !insertmacro Fail DirectoryInUse
  ${EndIf}
  # Node 进程仍在后台时，Windows 不允许以写入方式打开它的程序文件。
  ${If} ${FileExists} "${Directory}\runtime\node.exe"
    ClearErrors
    FileOpen $0 "${Directory}\runtime\node.exe" a
    ${If} ${Errors}
      !insertmacro Fail AppRunning
    ${EndIf}
    FileClose $0
  ${EndIf}
!macroend

!macro RemovePayload Directory
  InitPluginsDir
  File /oname=$PLUGINSDIR\remove-payload.exe "${REMOVE_PAYLOAD}"
  nsExec::Exec '"$PLUGINSDIR\remove-payload.exe" "${Directory}"'
  Pop $5
  ${If} $5 != "0"
    SetErrors
  ${EndIf}
!macroend

Function .onInit
  ${IfNot} ${AtLeastWin10}
  ${OrIfNot} ${IsNativeAMD64}
    !insertmacro Fail UnsupportedOS
  ${EndIf}
  SetShellVarContext current
  SetRegView 64
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\ClawChat"
FunctionEnd

Section "ClawChat"
  !insertmacro LockSetup
  !insertmacro CheckDataLocation
  !insertmacro CheckPayload "$INSTDIR\app"
  !insertmacro CheckPayload "$INSTDIR\previous"
  ClearErrors
  SetOutPath "$INSTDIR"
  IfErrors install_failed

  # 上次若在替换应用时中断，先恢复之前的安装。
  ${If} ${FileExists} "$INSTDIR\previous\."
    ${If} ${FileExists} "$INSTDIR\app\."
      !insertmacro RemovePayload "$INSTDIR\previous"
    ${Else}
      Rename "$INSTDIR\previous" "$INSTDIR\app"
    ${EndIf}
    IfErrors install_failed
  ${EndIf}

  GetTempFileName $Stage "$INSTDIR"
  IfErrors install_failed
  Delete "$Stage"
  SetOutPath "$Stage"
  IfErrors stage_failed
  File /r "${PAYLOAD}\*.*"
  IfErrors stage_failed
  SetOutPath "$INSTDIR"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  IfErrors stage_failed

  ${If} ${FileExists} "$INSTDIR\app\."
    Rename "$INSTDIR\app" "$INSTDIR\previous"
    IfErrors stage_failed
  ${EndIf}
  Rename "$Stage" "$INSTDIR\app"
  ${If} ${Errors}
    ${If} ${FileExists} "$INSTDIR\previous\."
      Rename "$INSTDIR\previous" "$INSTDIR\app"
    ${EndIf}
    Goto stage_failed
  ${EndIf}

  SetOutPath "$INSTDIR\app"
  CreateShortCut "$DESKTOP\ClawChat.lnk" "$INSTDIR\app\ClawChat.exe" "" "$INSTDIR\app\public\clawchat-pan.ico" 0
  CreateShortCut "$SMPROGRAMS\ClawChat.lnk" "$INSTDIR\app\ClawChat.exe" "" "$INSTDIR\app\public\clawchat-pan.ico" 0
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayName" "ClawChat"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayIcon" '"$INSTDIR\app\public\clawchat-pan.ico",0'
  WriteRegStr HKCU "${UNINSTALL_KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${UNINSTALL_KEY}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoRepair" 1
  IfErrors install_failed
  InitPluginsDir
  File /oname=$PLUGINSDIR\refresh-pinned-icons.exe "${REFRESH_ICONS}"
  nsExec::Exec '"$PLUGINSDIR\refresh-pinned-icons.exe" "$INSTDIR\app\ClawChat.exe" "$INSTDIR\app\public\clawchat-pan.ico"'
  Pop $0
  System::Call 'shell32::SHChangeNotify(i 0x2000, i 5, w "$DESKTOP\ClawChat.lnk", p 0)'
  System::Call 'shell32::SHChangeNotify(i 0x2000, i 5, w "$SMPROGRAMS\ClawChat.lnk", p 0)'
  System::Call 'shell32::SHChangeNotify(i 0x2000, i 5, w "$INSTDIR\app\ClawChat.exe", p 0)'
  !insertmacro RemovePayload "$INSTDIR\previous"
  !insertmacro UnlockSetup
  Goto installed

stage_failed:
  SetOutPath "$INSTDIR"
  !insertmacro RemovePayload "$Stage"
install_failed:
  !insertmacro Fail InstallFailed
installed:
SectionEnd

Function un.onInit
  SetShellVarContext current
  SetRegView 64
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\ClawChat"
FunctionEnd

Section "Uninstall"
  !insertmacro LockSetup
  !insertmacro CheckDataLocation
  !insertmacro CheckPayload "$INSTDIR\app"
  !insertmacro CheckPayload "$INSTDIR\previous"
  SetOutPath "$TEMP"
  ClearErrors
  ${If} ${FileExists} "$INSTDIR\app\."
    !insertmacro RemovePayload "$INSTDIR\app"
  ${EndIf}
  ${If} ${FileExists} "$INSTDIR\previous\."
    !insertmacro RemovePayload "$INSTDIR\previous"
  ${EndIf}
  ${If} ${Errors}
    !insertmacro Fail UninstallFailed
  ${EndIf}
  Delete "$DESKTOP\ClawChat.lnk"
  Delete "$SMPROGRAMS\ClawChat.lnk"
  DeleteRegKey HKCU "${UNINSTALL_KEY}"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  !insertmacro UnlockSetup
SectionEnd
