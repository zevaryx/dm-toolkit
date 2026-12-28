; The Windows installer. scripts/package.ts runs makensis on it.
;
; Installs for one user, into a fixed folder. The program is always in app\, so
; that the firewall's answer for node.exe still counts after an update.
; Exit codes: 0 done, 1 failed or cancelled, 3 the app is running.

Unicode true
ManifestDPIAware true
RequestExecutionLevel user
SetCompressor /SOLID lzma
SetCompressorDictSize 64
AllowSkipFiles off

!include MUI2.nsh
!include FileFunc.nsh
!include LogicLib.nsh
!include nsDialogs.nsh
!include WinVer.nsh
!include x64.nsh

!define FOLDER "$LOCALAPPDATA\Programs\DM Toolkit"
!define MENU "$SMPROGRAMS\DM Toolkit"
!define DESKTOP_LINK "$DESKTOP\DM Toolkit.lnk"
!define UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\DM Toolkit"
!define REPARSE_POINT 0x400

Name "DM Toolkit"
OutFile "${OUT}"
BrandingText "DM Toolkit ${VERSION}"
VIProductVersion "${VERSION_NUMBERS}"
VIAddVersionKey ProductName "DM Toolkit"
VIAddVersionKey ProductVersion "${VERSION}"
VIAddVersionKey FileVersion "${VERSION}"
VIAddVersionKey FileDescription "Installs D&D DM Toolkit"
VIAddVersionKey LegalCopyright ""

Var OldVersion
Var DesktopBox
Var WantsDesktop

!define MUI_ABORTWARNING
Page custom ReadyPage ReadyPageLeave
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_TITLE "DM Toolkit ${VERSION} is installed"
!define MUI_FINISHPAGE_TEXT "If Windows asks about the network, allow private networks."
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "Start DM Toolkit now"
!define MUI_FINISHPAGE_RUN_FUNCTION StartApp
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE English

; Sets the error flag if the path is a link to somewhere else. Removing what is
; in such a folder would remove files that are not ours.
!macro CheckNoLink PATH
  Push $0
  Push $1
  System::Call 'kernel32::GetFileAttributes(t "${PATH}") i .r0'
  ${If} $0 != -1
    IntOp $1 $0 & ${REPARSE_POINT}
    ${If} $1 <> 0
      SetErrors
    ${EndIf}
  ${EndIf}
  Pop $1
  Pop $0
!macroend

; Removes a folder of ours that holds a whole copy of the program. Sets the
; error flag if anything is left.
!macro RemoveCopy PATH
  ClearErrors
  !insertmacro CheckNoLink "${PATH}"
  ${IfNot} ${Errors}
    RMDir /r "${PATH}"
    ClearErrors
    ${If} ${FileExists} "${PATH}\*.*"
      SetErrors
    ${EndIf}
  ${Else}
    ; Testing the flag cleared it.
    SetErrors
  ${EndIf}
!macroend

; Removes app.old. Data next to the program is not normal, but it is never
; thrown away.
!macro RemoveOldCopy
  ${If} ${FileExists} "$INSTDIR\app.old\data\*.*"
    ${GetTime} "" "L" $0 $1 $2 $3 $4 $5 $6
    ClearErrors
    Rename "$INSTDIR\app.old" "$INSTDIR\app.kept-$2$1$0-$4$5$6"
  ${Else}
    !insertmacro RemoveCopy "$INSTDIR\app.old"
  ${EndIf}
!macroend

; Pushes 1 if the app runs, else 0. Windows does not open a program for writing
; while it runs.
!macro RunningFunction PREFIX
Function ${PREFIX}IsRunning
  Push $0
  ${If} ${FileExists} "$INSTDIR\app\node\node.exe"
    ClearErrors
    FileOpen $0 "$INSTDIR\app\node\node.exe" a
    ${If} ${Errors}
      ClearErrors
      StrCpy $0 1
    ${Else}
      FileClose $0
      StrCpy $0 0
    ${EndIf}
  ${Else}
    StrCpy $0 0
  ${EndIf}
  Exch $0
FunctionEnd

; Asks until the app is closed. On Cancel, and when silent, pushes 0.
Function ${PREFIX}WaitUntilClosed
  Push $0
  ${Do}
    Call ${PREFIX}IsRunning
    Pop $0
    ${If} $0 = 0
      StrCpy $0 1
      ${ExitDo}
    ${EndIf}
    ${If} ${Cmd} `MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "DM Toolkit is running. Close its window, then press Retry." /SD IDCANCEL IDCANCEL`
      StrCpy $0 0
      ${ExitDo}
    ${EndIf}
  ${Loop}
  Exch $0
FunctionEnd
!macroend
!insertmacro RunningFunction ""
!insertmacro RunningFunction "un."

Function .onInit
  ; Not from /D= or an earlier install: always this folder.
  StrCpy $INSTDIR "${FOLDER}"
  ${IfNot} ${RunningX64}
  ${OrIfNot} ${AtLeastWin10}
    MessageBox MB_OK|MB_ICONSTOP "DM Toolkit needs 64-bit Windows 10 or newer." /SD IDOK
    SetErrorLevel 1
    Quit
  ${EndIf}
  StrCpy $OldVersion ""
  StrCpy $WantsDesktop 1
  ${If} ${FileExists} "$INSTDIR\app\*.*"
  ${OrIf} ${FileExists} "$INSTDIR\app.old\*.*"
    ReadRegStr $OldVersion HKCU "${UNINSTALL_KEY}" "DisplayVersion"
    ; An update leaves a desktop shortcut away that was removed.
    ${IfNot} ${FileExists} "${DESKTOP_LINK}"
      StrCpy $WantsDesktop 0
    ${EndIf}
  ${EndIf}
FunctionEnd

Function ReadyPage
  !insertmacro MUI_HEADER_TEXT "Ready to install" "No administrator rights are needed."
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}
  ${If} $OldVersion == ""
    StrCpy $1 "Install DM Toolkit ${VERSION} for your account."
  ${ElseIf} $OldVersion == "${VERSION}"
    StrCpy $1 "Version ${VERSION} is installed. This installs it again. Your maps and sounds are kept."
  ${Else}
    StrCpy $1 "Version $OldVersion is installed. This updates it to ${VERSION}. Your maps and sounds are kept."
  ${EndIf}
  ${NSD_CreateLabel} 0 0 100% 24u "$1"
  Pop $0
  ${NSD_CreateCheckbox} 0 32u 100% 12u "Create a &desktop shortcut"
  Pop $DesktopBox
  ${If} $WantsDesktop = 1
    ${NSD_Check} $DesktopBox
  ${EndIf}
  ; The button that starts the work.
  GetDlgItem $0 $HWNDPARENT 1
  SendMessage $0 ${WM_SETTEXT} 0 "STR:$(^InstallBtn)"
  nsDialogs::Show
FunctionEnd

Function ReadyPageLeave
  ${NSD_GetState} $DesktopBox $0
  ${If} $0 = ${BST_CHECKED}
    StrCpy $WantsDesktop 1
  ${Else}
    StrCpy $WantsDesktop 0
  ${EndIf}
FunctionEnd

Function StartApp
  ; The same as opening the shortcut.
  ExecShell "open" "${MENU}\DM Toolkit.lnk"
FunctionEnd

; $R0: a sentence that says why, or nothing. Does not return.
Function Fail
  SetOutPath "$INSTDIR"
  !insertmacro RemoveCopy "$INSTDIR\app.new"
  SetOutPath "$TEMP"
  ${If} ${FileExists} "$INSTDIR\app\*.*"
    StrCpy $R1 "Setup could not finish. The version you had still works."
  ${ElseIf} ${FileExists} "$INSTDIR\app.old\*.*"
    StrCpy $R1 "Setup could not finish. The version you had is kept. Run this installer again."
  ${Else}
    StrCpy $R1 "Setup could not finish. Nothing was installed."
    RMDir "$INSTDIR"
  ${EndIf}
  ${If} $R0 != ""
    StrCpy $R1 "$R0$\r$\n$\r$\n$R1"
  ${EndIf}
  SetErrorLevel 1
  MessageBox MB_OK|MB_ICONSTOP "$R1" /SD IDOK
  Abort "$R1"
FunctionEnd

; The user closed the question about the running app. Does not return.
Function StopRunning
  SetOutPath "$INSTDIR"
  !insertmacro RemoveCopy "$INSTDIR\app.new"
  SetErrorLevel 3
  Abort "DM Toolkit is running. Nothing was changed."
FunctionEnd

; Renames $R2 to $R3. Virus scanners hold new files open for a moment, which
; blocks the rename, so this tries for ten seconds. Sets the error flag.
Function RenameFolder
  Push $0
  ${For} $0 1 20
    ClearErrors
    Rename "$R2" "$R3"
    ${IfNot} ${Errors}
      ${ExitFor}
    ${EndIf}
    Sleep 500
    ; Testing the flag cleared it.
    SetErrors
  ${Next}
  ; Pop does not touch the flag.
  Pop $0
FunctionEnd

Section Install
  StrCpy $R0 ""
  ClearErrors
  !insertmacro CheckNoLink "$INSTDIR"
  !insertmacro CheckNoLink "$INSTDIR\app"
  ${If} ${Errors}
    StrCpy $R0 "The folder $INSTDIR is a link to another place."
    Call Fail
  ${EndIf}

  ; An earlier update was cut short between its two renames.
  ${IfNot} ${FileExists} "$INSTDIR\app\*.*"
  ${AndIf} ${FileExists} "$INSTDIR\app.old\*.*"
    StrCpy $R2 "$INSTDIR\app.old"
    StrCpy $R3 "$INSTDIR\app"
    Call RenameFolder
    ; Going on would remove app.old, which is the only copy.
    ${If} ${Errors}
      Call Fail
    ${EndIf}
  ${EndIf}

  Call WaitUntilClosed
  Pop $0
  ${If} $0 = 0
    SetErrorLevel 3
    Abort "DM Toolkit is running. Nothing was changed."
  ${EndIf}

  !insertmacro RemoveCopy "$INSTDIR\app.new"
  ${If} ${Errors}
    StrCpy $R0 "Could not write to $INSTDIR."
    Call Fail
  ${EndIf}
  !insertmacro RemoveOldCopy
  ${If} ${Errors}
    StrCpy $R0 "Could not write to $INSTDIR."
    Call Fail
  ${EndIf}

  ClearErrors
  SetDetailsPrint textonly
  !include "${INSTALL_LIST}"
  SetDetailsPrint both
  ; Windows does not rename a folder that is a program's current folder, and
  ; SetOutPath made the last one ours.
  SetOutPath "$INSTDIR"
  ${If} ${Errors}
    StrCpy $R0 "Could not write to $INSTDIR."
    Call Fail
  ${EndIf}

  DetailPrint "Checking that this version works here"
  nsExec::ExecToLog /TIMEOUT=120000 '"$INSTDIR\app.new\node\node.exe" --disable-warning=ExperimentalWarning "$INSTDIR\app.new\check.mjs"'
  Pop $0
  ${If} $0 != 0
    StrCpy $R0 "This version does not work on this computer."
    Call Fail
  ${EndIf}

  ; Someone may have started the app in the meantime.
  Call WaitUntilClosed
  Pop $0
  ${If} $0 = 0
    Call StopRunning
  ${EndIf}

  ${If} ${FileExists} "$INSTDIR\app\*.*"
    StrCpy $R2 "$INSTDIR\app"
    StrCpy $R3 "$INSTDIR\app.old"
    Call RenameFolder
    ${If} ${Errors}
      Call Fail
    ${EndIf}
  ${EndIf}
  StrCpy $R2 "$INSTDIR\app.new"
  StrCpy $R3 "$INSTDIR\app"
  Call RenameFolder
  ${If} ${Errors}
    StrCpy $R2 "$INSTDIR\app.old"
    ${If} ${FileExists} "$INSTDIR\app.old\*.*"
      Call RenameFolder
    ${EndIf}
    Call Fail
  ${EndIf}

  ; The current folder of the shortcuts is the output folder, $INSTDIR.
  CreateDirectory "${MENU}"
  CreateShortcut "${MENU}\DM Toolkit.lnk" "$INSTDIR\app\launch.cmd" "--open"
  CreateShortcut "${MENU}\Reset DM password.lnk" "$INSTDIR\app\launch.cmd" "--reset-password"
  ${If} $WantsDesktop = 1
    CreateShortcut "${DESKTOP_LINK}" "$INSTDIR\app\launch.cmd" "--open"
  ${Else}
    Delete "${DESKTOP_LINK}"
  ${EndIf}

  WriteUninstaller "$INSTDIR\uninstall.exe"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayName" "DM Toolkit"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "Publisher" "DM Toolkit"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegStr HKCU "${UNINSTALL_KEY}" "QuietUninstallString" '"$INSTDIR\uninstall.exe" /S'
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "EstimatedSize" ${SIZE_KB}
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoRepair" 1

  !insertmacro RemoveOldCopy
  ; What is left of the old version is removed by the next update.
  ClearErrors
SectionEnd

Function un.onInit
  ; Not the folder this file is in, nor the one from the registry: someone could
  ; have changed those, and this removes files.
  StrCpy $INSTDIR "${FOLDER}"
FunctionEnd

Section Uninstall
  ; Out of the folder, or it could not be removed.
  SetOutPath "$TEMP"
  ClearErrors
  !insertmacro CheckNoLink "$INSTDIR"
  !insertmacro CheckNoLink "$INSTDIR\app"
  ${If} ${Errors}
    SetErrorLevel 1
    MessageBox MB_OK|MB_ICONSTOP "The folder $INSTDIR is a link to another place. Nothing was removed." /SD IDOK
    Abort "Nothing was removed."
  ${EndIf}

  Call un.WaitUntilClosed
  Pop $0
  ${If} $0 = 0
    SetErrorLevel 3
    Abort "DM Toolkit is running. Nothing was removed."
  ${EndIf}

  ; Only the files that this version brought.
  SetDetailsPrint textonly
  !include "${REMOVE_LIST}"
  SetDetailsPrint both
  !insertmacro RemoveCopy "$INSTDIR\app.new"
  ${IfNot} ${FileExists} "$INSTDIR\app.old\data\*.*"
    !insertmacro RemoveCopy "$INSTDIR\app.old"
  ${EndIf}

  Delete "${MENU}\DM Toolkit.lnk"
  Delete "${MENU}\Reset DM password.lnk"
  RMDir "${MENU}"
  Delete "${DESKTOP_LINK}"
  Delete "$INSTDIR\uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "${UNINSTALL_KEY}"

  ReadEnvStr $0 DMTK_DATA
  ${If} $0 == ""
    StrCpy $0 "$LOCALAPPDATA\DM Toolkit\data"
  ${EndIf}
  MessageBox MB_OK|MB_ICONINFORMATION "The app was removed. Your data is still in $0. Delete that folder if you do not want it." /SD IDOK
SectionEnd
