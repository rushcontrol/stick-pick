; Stick Pick — дополнения к установщику.
; Файл в UTF-8 с BOM, чтобы NSIS правильно прочитал русские названия.

; Последний экран установки: галочка «Открыть инструкцию» (включена по умолчанию)
!define MUI_FINISHPAGE_SHOWREADME "$INSTDIR\resources\docs\Инструкция Stick Pick.pdf"
!define MUI_FINISHPAGE_SHOWREADME_TEXT "Открыть инструкцию"

; Ярлык инструкции в меню «Пуск» рядом с программой
!macro customInstall
  CreateShortCut "$SMPROGRAMS\Инструкция Stick Pick.lnk" "$INSTDIR\resources\docs\Инструкция Stick Pick.pdf"
!macroend

!macro customUnInstall
  Delete "$SMPROGRAMS\Инструкция Stick Pick.lnk"
!macroend
