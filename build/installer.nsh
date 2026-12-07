; Stick Pick — дополнения к установщику.
; Файл в UTF-8 с BOM, чтобы NSIS правильно прочитал русские названия.

; Последний экран установки: галочка «Открыть инструкцию» (включена по умолчанию).
; Инструкцию открываем из копии во временной папке: если оставить её открытой
; прямо из папки программы, следующее обновление не сможет заменить файл.
!ifndef BUILD_UNINSTALLER
!define MUI_FINISHPAGE_SHOWREADME ""
!define MUI_FINISHPAGE_SHOWREADME_TEXT "Открыть инструкцию"
!define MUI_FINISHPAGE_SHOWREADME_FUNCTION spOpenManual

Function spOpenManual
  CopyFiles /SILENT "$INSTDIR\resources\docs\Stick-Pick-Instruction.pdf" "$TEMP\Инструкция Stick Pick.pdf"
  ExecShell "open" "$TEMP\Инструкция Stick Pick.pdf"
FunctionEnd
!endif

; Ярлык инструкции в меню «Пуск» рядом с программой
!macro customInstall
  ; ярлык запускает Stick Pick с --manual: программа откроет копию инструкции, а не сам файл
  Delete "$SMPROGRAMS\Инструкция Stick Pick.lnk"
  CreateShortCut "$SMPROGRAMS\Инструкция Stick Pick.lnk" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "--manual" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0
!macroend

!macro customUnInstall
  Delete "$SMPROGRAMS\Инструкция Stick Pick.lnk"
!macroend

; Перед установкой и удалением закрываем запущенный Stick Pick.
; Стандартная проверка electron-builder иногда не находит программу
; (например, если имя пользователя Windows написано по-русски) и просит закрыть её вручную.
!macro customCheckAppRunning
  StrCpy $R1 0
  sp_check:
  nsExec::Exec `"$SYSDIR\cmd.exe" /C "$SYSDIR\tasklist.exe" /FI "IMAGENAME eq ${APP_EXECUTABLE_FILENAME}" /NH | "$SYSDIR\findstr.exe" /I /C:"${APP_EXECUTABLE_FILENAME}"`
  Pop $R0
  ${if} $R0 == 0
    DetailPrint "Закрываем Stick Pick..."
    ${if} $R1 == 0
      ; новые версии сами сохраняют задачи, освобождают полосу экрана и выходят
      ${if} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
        ExecWait `"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --quit`
        Sleep 2500
      ${endIf}
    ${endIf}
    nsExec::Exec `"$SYSDIR\taskkill.exe" /F /T /IM "${APP_EXECUTABLE_FILENAME}"`
    Pop $R0
    Sleep 1000
    nsExec::Exec `"$SYSDIR\cmd.exe" /C "$SYSDIR\tasklist.exe" /FI "IMAGENAME eq ${APP_EXECUTABLE_FILENAME}" /NH | "$SYSDIR\findstr.exe" /I /C:"${APP_EXECUTABLE_FILENAME}"`
    Pop $R0
    ${if} $R0 == 0
      IntOp $R1 $R1 + 1
      ${if} $R1 < 3
        Sleep 1500
        Goto sp_check
      ${endIf}
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Stick Pick всё ещё работает.$\r$\n$\r$\nЗакройте его: правый клик по значку Stick Pick у часов → «Выйти». Если значка нет, откройте Диспетчер задач (Ctrl+Shift+Esc), выберите Stick Pick и нажмите «Снять задачу».$\r$\n$\r$\nЗатем нажмите «Повтор»." /SD IDCANCEL IDRETRY sp_retry
      Quit
      sp_retry:
      StrCpy $R1 1
      Goto sp_check
    ${endIf}
  ${endIf}
!macroend
