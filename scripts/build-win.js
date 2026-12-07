// Сборка установщика Windows из Linux без wine.
// electron-builder достаёт деинсталлятор из промежуточного .exe; обычно для этого
// он запускает его через wine, но умеет и прочитать файл напрямую (UninstallerReader).
// Включаем второй способ.
const macos = require('app-builder-lib/out/util/macosVersion');
macos.isMacOsCatalina = () => true;

const builder = require('electron-builder');
builder.build({ targets: builder.Platform.WINDOWS.createTarget('nsis', builder.Arch.x64), publish: 'never' })
  .then((files) => console.log('Готово:\n' + files.join('\n')))
  .catch((err) => { console.error(err); process.exit(1); });
