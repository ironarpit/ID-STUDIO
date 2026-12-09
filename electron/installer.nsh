; ID STUDIO Windows NSIS Upgrade Consistency Hooks
; Preserves appId (com.ironarpit.idstudio), APP_GUID (d9bde53d-092c-5166-8d06-b20a719ab2ec),
; and %APPDATA%\ID STUDIO (IndexedDB BSMIQOfflineOnlyDB_v1, persist:idstudio, settings, vault).

!macro customInit
  Push $0
  ${ifNot} ${isForCurrentUser}
    ${if} $hasPerMachineInstallation == "0"
      ReadRegStr $0 HKLM "${UNINSTALL_REGISTRY_KEY}" "UninstallString"
      ${if} $0 != ""
        StrCpy $hasPerMachineInstallation "1"
      ${endif}
    ${endif}
  ${endif}

  ${ifNot} ${isForAllUsers}
    ${if} $hasPerUserInstallation == "0"
      ReadRegStr $0 HKCU "${UNINSTALL_REGISTRY_KEY}" "UninstallString"
      ${if} $0 != ""
        StrCpy $hasPerUserInstallation "1"
      ${endif}
    ${endif}
  ${endif}
  Pop $0
!macroend

!macro customInstallMode
  !ifndef BUILD_UNINSTALLER
    ; Lock installation scope deterministically so EXE updates upgrade in place
    ; rather than creating a second HKLM/HKCU side-by-side application.
    ${ifNot} ${isForAllUsers}
      ${if} ${isForCurrentUser}
        StrCpy $isForceCurrentInstall "1"
      ${elseif} $hasPerMachineInstallation == "1"
        ; Existing All-Users (HKLM) install found — or both HKLM and HKCU installs exist.
        ; Upgrading in All-Users mode makes installSection.nsh cleanly replace HKLM and remove
        ; any duplicate HKCU copy while passing /KEEP_APP_DATA --updated (%APPDATA%\ID STUDIO preserved).
        StrCpy $isForceMachineInstall "1"
      ${else}
        ; Existing Per-User (HKCU) install or clean fresh install.
        ; Always use Per-User (%LOCALAPPDATA%\Programs\ID STUDIO) without interactive scope drift.
        StrCpy $isForceCurrentInstall "1"
      ${endif}
    ${endif}
  !endif
!macroend
