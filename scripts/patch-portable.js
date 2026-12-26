'use strict';
// Штатная обёртка portable при повторном запуске стирает файлы уже работающей программы.
// Добавляем проверку: если программа запущена, просто открываем её окно.
const fs = require('fs');
const file = require.resolve('app-builder-lib/templates/nsis/portable.nsi');
const MARK = '; shtab: повторный запуск';
const ANCHOR = '  RMDir /r $INSTDIR\n  SetOutPath $INSTDIR\n';
const src = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
if (!src.includes(MARK)) {
  if (src.split(ANCHOR).length !== 2) throw new Error('Шаблон portable.nsi изменился — проверьте scripts/patch-portable.js');
  fs.writeFileSync(file, src.replace(ANCHOR, () => `  ${MARK}
  Delete "$INSTDIR\\\${APP_EXECUTABLE_FILENAME}"
  IfFileExists "$INSTDIR\\\${APP_EXECUTABLE_FILENAME}" 0 shtab_unpack
    \${StdUtils.GetAllParameters} $R0 0
    Exec '"$INSTDIR\\\${APP_EXECUTABLE_FILENAME}" $R0'
    Quit
  shtab_unpack:

${ANCHOR}`));
}
