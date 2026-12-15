; Lists Eclipse as a web browser on Windows, so it appears in Settings > Apps > Default apps and can
; be chosen there (Windows doesn't let apps make themselves the default). electron-builder includes
; this file in the installer. SHCTX is the current user, or all users for an install for everyone.
; Links arrive as `Eclipse.exe -- "<link>"`: after "--" nothing is read as an option (see
; urlsFromArgs in main.js). The names here (Eclipse, EclipseURL, EclipseHTML) match main.js.

!macro eclipseRegisterClass CLASS DESCRIPTION
  WriteRegStr SHCTX "Software\Classes\${CLASS}" "" "${DESCRIPTION}"
  WriteRegStr SHCTX "Software\Classes\${CLASS}" "FriendlyTypeName" "${DESCRIPTION}"
  WriteRegStr SHCTX "Software\Classes\${CLASS}\DefaultIcon" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
  WriteRegStr SHCTX "Software\Classes\${CLASS}\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" -- "%1"'
!macroend

!macro customInstall
  !define /ifndef ECLIPSE_KEY "Software\Clients\StartMenuInternet\Eclipse"
  !insertmacro eclipseRegisterClass "EclipseURL" "Eclipse URL"
  WriteRegStr SHCTX "Software\Classes\EclipseURL" "URL Protocol" ""
  !insertmacro eclipseRegisterClass "EclipseHTML" "Eclipse HTML Document"

  WriteRegStr SHCTX "${ECLIPSE_KEY}" "" "Eclipse"
  WriteRegStr SHCTX "${ECLIPSE_KEY}\DefaultIcon" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
  WriteRegStr SHCTX "${ECLIPSE_KEY}\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}"'
  WriteRegStr SHCTX "${ECLIPSE_KEY}\Capabilities" "ApplicationName" "Eclipse"
  WriteRegStr SHCTX "${ECLIPSE_KEY}\Capabilities" "ApplicationDescription" "A web browser."
  WriteRegStr SHCTX "${ECLIPSE_KEY}\Capabilities" "ApplicationIcon" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
  WriteRegStr SHCTX "${ECLIPSE_KEY}\Capabilities\StartMenu" "StartMenuInternet" "Eclipse"
  WriteRegStr SHCTX "${ECLIPSE_KEY}\Capabilities\URLAssociations" "http" "EclipseURL"
  WriteRegStr SHCTX "${ECLIPSE_KEY}\Capabilities\URLAssociations" "https" "EclipseURL"
  WriteRegStr SHCTX "${ECLIPSE_KEY}\Capabilities\FileAssociations" ".htm" "EclipseHTML"
  WriteRegStr SHCTX "${ECLIPSE_KEY}\Capabilities\FileAssociations" ".html" "EclipseHTML"
  WriteRegStr SHCTX "${ECLIPSE_KEY}\Capabilities\FileAssociations" ".xhtml" "EclipseHTML"
  WriteRegStr SHCTX "${ECLIPSE_KEY}\Capabilities\FileAssociations" ".pdf" "EclipseHTML"
  WriteRegStr SHCTX "Software\RegisteredApplications" "Eclipse" "${ECLIPSE_KEY}\Capabilities"
  ; Tell Windows the list of apps changed.
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro customUnInstall
  DeleteRegValue SHCTX "Software\RegisteredApplications" "Eclipse"
  DeleteRegKey SHCTX "Software\Clients\StartMenuInternet\Eclipse"
  DeleteRegKey SHCTX "Software\Classes\EclipseURL"
  DeleteRegKey SHCTX "Software\Classes\EclipseHTML"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend
