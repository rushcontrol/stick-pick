// Stick Pick — главный процесс Electron
const {
  app, BrowserWindow, ipcMain, nativeTheme, screen, globalShortcut, Tray, Menu, Notification, nativeImage, shell,
  dialog, protocol, net,
} = require('electron');
const { pathToFileURL } = require('url');
const path = require('path');
const fs = require('fs');
const Schedule = require('./renderer/schedule.js');
const { AppBar } = require('./appbar.js');
const { Storage } = require('./storage.js');
const { createUpdater } = require('./updater.js');
const { Attachments, MAX_SIZE } = require('./attachments.js');

// маленькие картинки вложений: stickfile://thumb/<id>
protocol.registerSchemesAsPrivileged([{ scheme: 'stickfile', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

const PROTOCOL = 'stickpick';
const SNOOZE_MIN = 10;
let storage;
let attachments;

function trySave() { try { storage.save(data); } catch (err) { console.error('save failed', err); } }

let data;
let win;
let tray;
let appbar;
let quitting = false;
let updater;
let updateState = { status: 'idle' };

// Картинки: в собранном приложении лежат рядом с программой (Windows должен уметь их прочитать)
function asset(name) {
  const packed = path.join(process.resourcesPath || '', 'assets', name);
  return app.isPackaged && fs.existsSync(packed) ? packed : path.join(__dirname, 'assets', name);
}

// ---------- окно ----------
function boundsAreVisible(b) {
  if (b.x == null || b.y == null) return false;
  return screen.getAllDisplays().some(({ workArea: a }) =>
    b.x < a.x + a.width - 40 && b.x + b.width > a.x + 40 &&
    b.y >= a.y - 10 && b.y < a.y + a.height - 40);
}

function themeBg() {
  const dark = data.settings.theme === 'dark' ||
    (data.settings.theme === 'system' && nativeTheme.shouldUseDarkColors);
  return dark ? '#171B24' : '#FFFFFF';
}

function createWindow({ hidden = false } = {}) {
  const b = data.window;
  nativeTheme.themeSource = data.settings.theme;

  win = new BrowserWindow({
    width: b.width,
    height: b.height,
    ...(boundsAreVisible(b) ? { x: b.x, y: b.y } : {}),
    minWidth: 260,
    minHeight: 320,
    frame: false,
    show: false,
    title: 'Stick Pick',
    backgroundColor: themeBg(),
    icon: asset('icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
    },
  });

  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  // файл, брошенный мимо заметки, не должен открываться вместо программы
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  appbar = new AppBar(win, {
    // когда открыто полноэкранное видео или игра — не лезем поверх
    onFullscreen: (on) => { if (data.dock.docked) win.setAlwaysOnTop(!on); },
  });

  win.once('ready-to-show', () => {
    if (data.dock.docked) applyDock(true);
    if (!hidden) win.show();
  });

  // спрятанное или свёрнутое окно освобождает полосу экрана, открытое — занимает снова
  win.on('hide', () => { if (data.dock.docked) appbar.release(); });
  win.on('minimize', () => { if (data.dock.docked) appbar.release(); });
  win.on('show', () => { if (data.dock.docked) appbar.dock(data.dock.edge, data.dock.width); });
  win.on('restore', () => { if (data.dock.docked) appbar.dock(data.dock.edge, data.dock.width); });

  const rememberBounds = () => {
    // в закреплённом режиме и пока окно переходит между режимами не трогаем обычный размер
    if (data.dock.docked || Date.now() < freezeBoundsUntil) return;
    if (!win.isMinimized() && !win.isMaximized() && win.isVisible()) {
      data.window = { ...data.window, ...win.getBounds() };
    }
  };
  win.on('resize', rememberBounds);
  win.on('move', rememberBounds);

  // закреплённое окно сдвинули не мы (например, Windows при делении экрана) — возвращаем к краю
  let guardTimer = null;
  const guardDock = () => {
    if (!data.dock.docked || dockDrag) return;
    clearTimeout(guardTimer);
    guardTimer = setTimeout(() => {
      if (data.dock.docked && !dockDrag && win.isVisible() && !win.isMinimized()) appbar.guard();
    }, 300);
  };
  win.on('resize', guardDock);
  win.on('move', guardDock);

  // Крестик прячет окно в трей, чтобы напоминания продолжали приходить
  win.on('close', (e) => {
    rememberBounds();
    trySave();
    if (quitting) return;
    e.preventDefault();
    win.hide();
    if (!data.app.trayHintShown) {
      data.app.trayHintShown = true;
      trySave();
      notify({
        title: 'Stick Pick работает в трее',
        body: 'Напоминания будут приходить. Открыть окно: значок у часов или Ctrl+Alt+N.',
      });
    }
  });
  win.on('focus', () => win.flashFrame(false));
}

// ---------- закрепление ----------
let freezeBoundsUntil = 0;

// Обычный размер окна, к которому возвращаемся после открепления
function normalBounds() {
  const b = data.window;
  const work = screen.getDisplayMatching(b.x != null ? b : screen.getPrimaryDisplay().bounds).workArea;
  // если вдруг запомнилась сама полоса (во всю высоту экрана), берём размер по умолчанию
  if (!b.width || !b.height || b.height >= work.height - 4) return { width: 380, height: 720 };
  return b;
}

function restoreNormalBounds() {
  const b = normalBounds();
  if (boundsAreVisible(b)) win.setBounds({ x: b.x, y: b.y, width: b.width, height: b.height });
  else { win.setSize(b.width, b.height); win.center(); }
}

function applyDock(on) {
  freezeBoundsUntil = Date.now() + 1000;
  if (on) {
    win.setMaximizable(false);
    win.setResizable(false);
    win.setMovable(false);
    win.setAlwaysOnTop(true);
    win.setSkipTaskbar(false);
    appbar.dock(data.dock.edge, data.dock.width);
  } else {
    appbar.release();
    win.setAlwaysOnTop(false);
    win.setResizable(true);
    win.setMovable(true);
    win.setMaximizable(true);
    restoreNormalBounds();
    // Windows может ещё раз подвинуть окно, когда освобождает полосу, поэтому повторяем
    setTimeout(() => { if (win && !data.dock.docked) restoreNormalBounds(); }, 250);
  }
  win.webContents.send('dock:state', { docked: on, edge: data.dock.edge });
}

function setDocked(on) {
  if (on === data.dock.docked) return;
  if (on && win.isMaximized()) win.unmaximize();
  if (on && !win.isMinimized() && Date.now() >= freezeBoundsUntil) data.window = { ...data.window, ...win.getBounds() };
  data.dock.docked = on;
  applyDock(on);
  trySave();
  updateTrayMenu();
}

function setDockEdge(edge) {
  data.dock.edge = edge;
  if (data.dock.docked) { appbar.release(); appbar.dock(edge, data.dock.width); }
  win.webContents.send('dock:state', { docked: data.dock.docked, edge });
  trySave();
  updateTrayMenu();
}

function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// ---------- трей ----------
function createTray() {
  tray = new Tray(nativeImage.createFromPath(asset(process.platform === 'win32' ? 'tray.ico' : 'icon-32.png')));
  tray.setToolTip('Stick Pick');
  tray.on('click', () => {
    if (win.isVisible() && !win.isMinimized() && win.isFocused()) win.hide();
    else showWindow();
  });
  updateTrayMenu();
}

function updateTrayMenu() {
  if (!tray) return;
  const open = (data.tasks || []).filter((t) => !t.done).length;
  tray.setToolTip(open ? `Stick Pick — задач: ${open}` : 'Stick Pick — всё сделано');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: `Stick Pick ${app.getVersion()}`, enabled: false },
    ...(updateState.status === 'ready'
      ? [{ label: `Перезапустить и обновить до ${updateState.version}`, click: () => updater.install() }]
      : []),
    { type: 'separator' },
    { label: 'Открыть Stick Pick', click: showWindow },
    { label: 'Новая задача', accelerator: 'Ctrl+Alt+N', click: () => { showWindow(); win.webContents.send('focus-add'); } },
    { type: 'separator' },
    { label: 'Закрепить сбоку экрана', type: 'checkbox', checked: !!data.dock.docked, click: (item) => { showWindow(); setDocked(item.checked); } },
    {
      label: 'Сторона',
      submenu: [
        { label: 'Справа', type: 'radio', checked: data.dock.edge === 'right', click: () => setDockEdge('right') },
        { label: 'Слева', type: 'radio', checked: data.dock.edge === 'left', click: () => setDockEdge('left') },
      ],
    },
    {
      label: 'Размер текста',
      submenu: [[13, 'Мелкий'], [14, 'Обычный'], [16, 'Крупный']].map(([n, label]) => ({
        label, type: 'radio', checked: (data.settings.fontSize || 14) === n,
        click: () => { showWindow(); win.webContents.send('font:set', n); },
      })),
    },
    { type: 'separator' },
    {
      label: 'Запускать вместе с Windows', type: 'checkbox', checked: !!data.app.autostart,
      click: (item) => { data.app.autostart = item.checked; applyAutostart(); trySave(); },
    },
    { type: 'separator' },
    { label: 'Инструкция', click: openManual },
    { label: 'Проверить обновления', enabled: !['checking', 'downloading'].includes(updateState.status), click: () => updater.check(true) },
    { label: 'Папка с задачами и копиями', click: () => shell.openPath(app.getPath('userData')) },
    { label: 'Выйти', click: () => { quitting = true; app.quit(); } },
  ]));
}

function openManual() {
  // в установленной программе у файла латинское имя: установщик плохо переносит русские имена файлов
  const src = app.isPackaged
    ? path.join(process.resourcesPath, 'docs', 'Stick-Pick-Instruction.pdf')
    : path.join(__dirname, '..', 'docs', 'Инструкция Stick Pick.pdf');
  // Открываем копию: если оставить открытым сам файл из папки программы,
  // следующее обновление не сможет его заменить.
  const copy = path.join(app.getPath('userData'), 'Инструкция Stick Pick.pdf');
  try { fs.mkdirSync(path.dirname(copy), { recursive: true }); fs.copyFileSync(src, copy); } catch { /* копия уже открыта — покажем её */ }
  const file = fs.existsSync(copy) ? copy : src;
  return shell.openPath(file).then((err) => { if (err) console.error('manual', err); });
}

// ---------- автозапуск ----------
function applyAutostart() {
  if (!app.isPackaged) return; // при разработке не прописываем в автозапуск
  app.setLoginItemSettings({ openAtLogin: !!data.app.autostart, args: ['--autostart'] });
}

// ---------- уведомления ----------
const liveNotes = new Set(); // держим ссылки, иначе Windows-уведомления теряют клики

function xml(s) {
  return String(s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));
}
function shorten(s, n) { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; }

function notify({ title, body, taskId = null, actions = false }) {
  if (!Notification.isSupported()) return;
  const opts = { title, body, icon: asset('icon-256.png'), silent: false };

  if (process.platform === 'win32') {
    const icon = 'file:///' + asset('icon-256.png').replace(/\\/g, '/');
    const open = `${PROTOCOL}://open${taskId ? `?id=${encodeURIComponent(taskId)}` : ''}`;
    const buttons = actions && taskId ? `
      <actions>
        <action content="Понятно" activationType="system" arguments="dismiss"/>
        <action content="Через ${SNOOZE_MIN} минут" activationType="protocol" arguments="${PROTOCOL}://snooze?id=${encodeURIComponent(taskId)}"/>
      </actions>` : '';
    opts.toastXml = `
<toast launch="${xml(open)}" activationType="protocol"${buttons ? ' scenario="reminder"' : ''}>
  <visual><binding template="ToastGeneric">
    <text>${xml(title)}</text>
    <text>${xml(body)}</text>
    <image placement="appLogoOverride" src="${xml(icon)}"/>
  </binding></visual>${buttons}
  <audio src="ms-winsoundevent:Notification.Reminder"/>
</toast>`;
  }

  const n = new Notification(opts);
  liveNotes.add(n);
  n.on('click', () => handleAction('open', taskId));
  n.on('close', () => liveNotes.delete(n));
  n.on('failed', (_e, err) => {
    // запасной вариант — обычное уведомление без кнопок
    console.error('toast failed', err);
    liveNotes.delete(n);
    const simple = new Notification({ title, body, icon: asset('icon-256.png') });
    liveNotes.add(simple);
    simple.on('click', () => handleAction('open', taskId));
    simple.on('close', () => liveNotes.delete(simple));
    simple.show();
  });
  n.show();
  setTimeout(() => liveNotes.delete(n), 6 * 60 * 60 * 1000);
}

function fmtTime(d) { return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`; }

function checkReminders() {
  if (!data) return;
  const now = new Date();
  const due = Schedule.dueReminders(data.tasks, data.fired, data.snooze, now);
  if (!due.length) return;

  due.forEach((d) => {
    data.fired[d.task.id] = d.key;
    delete data.snooze[d.task.id];
  });
  trySave();

  const missed = due.filter((d) => d.missed);
  const onTime = due.filter((d) => !d.missed);

  onTime.forEach((d) => {
    const note = shorten(d.task.note, 120);
    notify({
      title: shorten(d.task.text, 80),
      body: note || (d.snoozed ? 'Отложенное напоминание' : `Напоминание на ${fmtTime(d.when)}`),
      taskId: d.task.id,
      actions: true,
    });
  });

  if (missed.length > 2) {
    notify({
      title: `Пропущено напоминаний: ${missed.length}`,
      body: missed.slice(0, 3).map((d) => '• ' + shorten(d.task.text, 40)).join('\n') + (missed.length > 3 ? '\n…' : ''),
    });
  } else {
    missed.forEach((d) => {
      const day = Schedule.ymd(d.when) === Schedule.ymd(now) ? '' : ` ${d.when.getDate()}.${String(d.when.getMonth() + 1).padStart(2, '0')}`;
      notify({
        title: `Пропущено: ${shorten(d.task.text, 70)}`,
        body: `Было в ${fmtTime(d.when)}${day}`,
        taskId: d.task.id,
        actions: true,
      });
    });
  }

  if (win) {
    win.webContents.send('reminder:fired', due.map((d) => d.task.id));
    if (!win.isFocused()) win.flashFrame(true);
  }
}

// Не держим в памяти отметки удалённых задач
function pruneReminderState() {
  const ids = new Set(data.tasks.map((t) => t.id));
  for (const m of [data.fired, data.snooze]) for (const id of Object.keys(m)) if (!ids.has(id)) delete m[id];
}

// ---------- действия из уведомлений (stickpick://...) ----------
function handleAction(action, id) {
  if (action === 'done' || action === 'dismiss') {
    // «Понятно» просто закрывает уведомление: выполненной задача становится только по галочке.
    // («done» — кнопка «Готово» из уведомлений старых версий, ведёт себя так же)
  } else if (action === 'snooze' && id) {
    data.snooze[id] = Date.now() + SNOOZE_MIN * 60 * 1000;
    trySave();
  } else {
    showWindow();
    if (id) win?.webContents.send('task:open', id);
  }
}

function handleUrl(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== `${PROTOCOL}:`) return false;
    handleAction(u.hostname, u.searchParams.get('id'));
    return true;
  } catch { return false; }
}
const urlFromArgv = (argv) => argv.find((a) => typeof a === 'string' && a.startsWith(`${PROTOCOL}://`));

// ---------- IPC ----------
ipcMain.on('data:load', (e) => { e.returnValue = { tasks: data.tasks, settings: data.settings }; });
ipcMain.on('data:save', (_e, payload) => {
  data.tasks = payload.tasks;
  data.settings = payload.settings;
  pruneReminderState();
  trySave();
  updateTrayMenu();
  setTimeout(checkReminders, 300);
});
// ---------- вложения ----------
ipcMain.handle('files:add-paths', (_e, paths) => (Array.isArray(paths) ? paths : []).map((p) => attachments.addPath(String(p))));
ipcMain.handle('files:add-buffer', (_e, { name, data }) => attachments.addBuffer(String(name || 'файл'), data));
ipcMain.handle('files:pick', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Прикрепить файлы', properties: ['openFile', 'multiSelections'] });
  return r.canceled ? [] : r.filePaths.map((p) => attachments.addPath(p));
});
ipcMain.handle('files:open', async (_e, id) => {
  const p = attachments.filePath(id);
  if (!p) return 'missing';
  const err = await shell.openPath(p);
  return err || 'ok';
});
ipcMain.on('files:reveal', (_e, id) => {
  const p = attachments.filePath(id);
  if (p) shell.showItemInFolder(p);
});
// ссылка из заметки — в браузере по умолчанию
ipcMain.on('link:open', (_e, url) => {
  try {
    const u = new URL(String(url));
    if (['http:', 'https:', 'mailto:'].includes(u.protocol)) shell.openExternal(u.toString());
  } catch { /* не ссылка */ }
});
ipcMain.on('files:max', (e) => { e.returnValue = MAX_SIZE; });

ipcMain.on('theme:set', (_e, theme) => {
  nativeTheme.themeSource = theme;
  if (win) win.setBackgroundColor(themeBg());
});
ipcMain.on('dock:get', (e) => { e.returnValue = { docked: data.dock.docked, edge: data.dock.edge }; });
ipcMain.on('dock:toggle', () => setDocked(!data.dock.docked));
ipcMain.on('dock:resize-live', (_e, width) => { if (data.dock.docked) appbar.previewWidth(width); });
// перетаскивание закреплённого окна за верхнюю панель:
// у левого края закрепляется слева, у правого справа, посередине открепляется
let dockDrag = null;
function dragZone() {
  const c = screen.getCursorScreenPoint();
  const work = screen.getDisplayNearestPoint(c).workArea;
  const k = (c.x - work.x) / work.width;
  return k < 0.3 ? 'left' : k > 0.7 ? 'right' : 'free';
}
ipcMain.on('dock:drag-start', () => {
  if (!data.dock.docked || dockDrag) return;
  const c = screen.getCursorScreenPoint();
  const b = win.getBounds();
  dockDrag = { dx: c.x - b.x, dy: c.y - b.y, zone: data.dock.edge };
  appbar.release();
  win.webContents.send('dock:drag-zone', dockDrag.zone);
});
ipcMain.on('dock:drag-move', () => {
  if (!dockDrag) return;
  appbar.dragTo(screen.getCursorScreenPoint().x - dockDrag.dx);
  const zone = dragZone();
  if (zone !== dockDrag.zone) {
    dockDrag.zone = zone;
    win.webContents.send('dock:drag-zone', zone);
  }
});
ipcMain.on('dock:drag-end', () => {
  if (!dockDrag) return;
  const zone = dragZone();
  const { dx } = dockDrag;
  dockDrag = null;
  win.webContents.send('dock:drag-zone', null);
  if (zone === 'free') {
    // окно становится обычным там, где его отпустили
    const c = screen.getCursorScreenPoint();
    const n = normalBounds();
    data.window = { ...data.window, width: n.width, height: n.height, x: Math.round(c.x - Math.min(dx, n.width - 60)), y: Math.round(c.y - 18) };
    setDocked(false);
    return;
  }
  data.dock.edge = zone;
  appbar.dock(zone, data.dock.width);
  win.webContents.send('dock:state', { docked: true, edge: zone });
  trySave();
  updateTrayMenu();
});

// правый клик по кнопке закрепления: выбрать сторону
ipcMain.on('dock:menu', () => {
  const dockTo = (edge) => {
    if (data.dock.docked) setDockEdge(edge);
    else { data.dock.edge = edge; setDocked(true); }
  };
  Menu.buildFromTemplate([
    { label: 'Закрепить справа', type: 'radio', checked: data.dock.docked && data.dock.edge === 'right', click: () => dockTo('right') },
    { label: 'Закрепить слева', type: 'radio', checked: data.dock.docked && data.dock.edge === 'left', click: () => dockTo('left') },
    { type: 'separator' },
    { label: 'Обычное окно', type: 'radio', checked: !data.dock.docked, click: () => setDocked(false) },
  ]).popup({ window: win });
});

ipcMain.on('dock:resize-end', (_e, width) => {
  if (!data.dock.docked) return;
  data.dock.width = appbar.previewWidth(width);
  appbar.dock(data.dock.edge, data.dock.width);
  trySave();
});
ipcMain.on('update:install', () => updater?.install());
ipcMain.on('update:get', (e) => { e.returnValue = updateState; });
ipcMain.on('win:minimize', () => win && win.minimize());
ipcMain.on('win:toggle-maximize', () => {
  if (!win || data.dock.docked) return;
  if (win.isMaximized()) win.unmaximize(); else win.maximize();
});
ipcMain.on('win:close', () => win && win.close());

nativeTheme.on('updated', () => {
  if (win) win.webContents.send('theme:system-changed', nativeTheme.shouldUseDarkColors);
});

// ---------- запуск ----------
// «Stick Pick.exe --quit» вызывает установщик, чтобы программа закрылась сама:
// сохранила задачи и освободила полосу экрана
const QUIT_FLAG = '--quit';

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else if (process.argv.includes(QUIT_FLAG)) {
  // программа не была запущена, закрывать нечего
  app.exit(0);
} else if (process.argv.includes('--manual')) {
  // ярлык «Инструкция Stick Pick» из меню «Пуск», когда программа не запущена
  app.whenReady().then(() => openManual()).finally(() => setTimeout(() => app.exit(0), 1500));
} else {
  // ссылки stickpick:// из уведомлений открывают уже запущенную программу
  if (app.isPackaged) app.setAsDefaultProtocolClient(PROTOCOL);
  else app.setAsDefaultProtocolClient(PROTOCOL, process.execPath, [path.resolve(process.argv[1] || '.')]);

  app.on('second-instance', (_e, argv) => {
    if (argv.includes(QUIT_FLAG)) { quitting = true; trySave(); app.quit(); return; }
    if (argv.includes('--manual')) { openManual(); return; }
    const url = urlFromArgv(argv);
    if (!url || !handleUrl(url)) showWindow();
  });
  app.setAppUserModelId('com.stickpick.app');

  app.whenReady().then(() => {
    // без стандартного меню: иначе Ctrl+R перезагружает окно, а Ctrl+плюс увеличивает всё подряд
    Menu.setApplicationMenu(null);
    storage = new Storage(app.getPath('userData'));
    data = storage.load();
    attachments = new Attachments(path.join(app.getPath('userData'), 'attachments'), { nativeImage });
    attachments.cleanup(data.tasks);
    setInterval(() => attachments.cleanup(data.tasks), 24 * 3600 * 1000);
    protocol.handle('stickfile', (req) => {
      const u = new URL(req.url);
      const p = u.host === 'thumb' ? attachments.thumbPath(u.pathname.slice(1)) : null;
      return p ? net.fetch(pathToFileURL(p).toString()) : new Response('', { status: 404 });
    });
    // перед первым запуском новой версии — копия задач
    storage.versionBackup(data.appVersion, app.getVersion());
    data.appVersion = app.getVersion();
    data.app.firstRunDone = true;
    applyAutostart();
    trySave();

    const startUrl = urlFromArgv(process.argv);
    createWindow();
    createTray();

    // Ctrl+Alt+N из любой программы: показать окно и сразу поле новой задачи
    globalShortcut.register('Control+Alt+N', () => {
      showWindow();
      win.webContents.send('focus-add');
    });

    updater = createUpdater({
      onState: (st) => {
        const prev = updateState.status;
        updateState = st;
        updateTrayMenu();
        win?.webContents.send('update:state', st);
        if (st.status === 'ready' && prev !== 'ready') {
          notify({ title: `Готово обновление Stick Pick ${st.version}`, body: 'Нажмите «Обновить» в окне или выберите это в меню значка у часов. Задачи сохранятся.' });
        }
        if (updater?.manual && prev === 'checking') {
          if (st.status === 'latest') notify({ title: 'Обновлений нет', body: `У вас последняя версия: ${app.getVersion()}` });
          if (st.status === 'error') notify({ title: 'Не удалось проверить обновления', body: 'Проверьте интернет и попробуйте позже.' });
        }
      },
      beforeInstall: () => {
        quitting = true;
        appbar?.release();
        trySave();
        storage.backup(`before-update-${updateState.version || 'new'}`);
      },
    });

    win.webContents.once('did-finish-load', () => {
      if (startUrl) handleUrl(startUrl);
      if (storage.recovered && storage.recovered !== 'none') {
        notify({ title: 'Задачи восстановлены из копии', body: `Файл задач был повреждён. Восстановлено из ${storage.recovered}.` });
      } else if (storage.recovered === 'none') {
        notify({ title: 'Файл задач повреждён', body: 'Копий не нашлось. Старый файл сохранён в папке программы (меню значка → «Папка с задачами и копиями»).' });
      }
      // при включении сразу показываем то, что пропустили
      setTimeout(checkReminders, 1500);
    });
    setInterval(checkReminders, 15 * 1000);

    // сменились мониторы или масштаб — пересчитываем полосу
    const replace = () => { if (data.dock.docked && win.isVisible() && !win.isMinimized()) setTimeout(() => appbar.place(), 300); };
    screen.on('display-metrics-changed', replace);
    screen.on('display-added', replace);
    screen.on('display-removed', replace);
  });

  app.on('before-quit', () => { quitting = true; appbar?.release(); });
  app.on('will-quit', () => globalShortcut.unregisterAll());
  app.on('window-all-closed', () => { if (quitting) app.quit(); });
}
