// Stick Pick — автообновление через GitHub Releases.
// Программа сама проверяет новую версию (при запуске и раз в 6 часов), тихо скачивает её
// и предлагает перезапуститься. Если отказаться, обновление поставится при следующем выходе.
const { app } = require('electron');

const CHECK_EVERY = 6 * 60 * 60 * 1000;

function createUpdater({ onState, beforeInstall }) {
  const state = { status: 'idle', version: null, error: null };
  const set = (patch) => { Object.assign(state, patch); onState?.({ ...state }); };

  if (!app.isPackaged) {
    // при разработке обновлений нет
    return { state, check: () => set({ status: 'dev' }), install: () => {} };
  }

  const { autoUpdater } = require('electron-updater');
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowPrerelease = false;
  autoUpdater.logger = { info: () => {}, warn: console.warn, error: console.error, debug: () => {} };

  autoUpdater.on('checking-for-update', () => set({ status: 'checking', error: null }));
  autoUpdater.on('update-not-available', () => set({ status: 'latest' }));
  autoUpdater.on('update-available', (info) => set({ status: 'downloading', version: info.version }));
  autoUpdater.on('update-downloaded', (info) => set({ status: 'ready', version: info.version }));
  autoUpdater.on('error', (err) => set({ status: 'error', error: String(err && err.message || err) }));

  let manual = false;
  const check = (isManual = false) => {
    manual = isManual;
    if (state.status === 'downloading' || state.status === 'ready') { set({}); return; }
    autoUpdater.checkForUpdates().catch((err) => set({ status: 'error', error: String(err.message || err) }));
  };

  setTimeout(() => check(false), 20 * 1000);
  setInterval(() => check(false), CHECK_EVERY);

  return {
    state,
    get manual() { return manual; },
    check,
    install: () => {
      beforeInstall?.();
      // тихая установка и сразу запуск новой версии
      setImmediate(() => autoUpdater.quitAndInstall(true, true));
    },
  };
}

module.exports = { createUpdater };
