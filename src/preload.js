// Мост между окном и главным процессом: только нужные функции, ничего лишнего.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('stickpick', {
  load: () => ipcRenderer.sendSync('data:load'),
  save: (payload) => ipcRenderer.send('data:save', payload),
  setTheme: (theme) => ipcRenderer.send('theme:set', theme),
  minimize: () => ipcRenderer.send('win:minimize'),
  toggleMaximize: () => ipcRenderer.send('win:toggle-maximize'),
  close: () => ipcRenderer.send('win:close'),
  onTaskDone: (cb) => ipcRenderer.on('task:done', (_e, id) => cb(id)),
  onTaskOpen: (cb) => ipcRenderer.on('task:open', (_e, id) => cb(id)),
  onReminderFired: (cb) => ipcRenderer.on('reminder:fired', (_e, ids) => cb(ids)),
  getDock: () => ipcRenderer.sendSync('dock:get'),
  toggleDock: () => ipcRenderer.send('dock:toggle'),
  resizeDock: (w) => ipcRenderer.send('dock:resize-live', w),
  resizeDockEnd: (w) => ipcRenderer.send('dock:resize-end', w),
  onDockState: (cb) => ipcRenderer.on('dock:state', (_e, st) => cb(st)),
  installUpdate: () => ipcRenderer.send('update:install'),
  getUpdate: () => ipcRenderer.sendSync('update:get'),
  onUpdateState: (cb) => ipcRenderer.on('update:state', (_e, st) => cb(st)),
  onFocusAdd: (cb) => ipcRenderer.on('focus-add', () => cb()),
  // вложения
  filePath: (file) => { try { return webUtils.getPathForFile(file) || ''; } catch { return ''; } },
  addFilePaths: (paths) => ipcRenderer.invoke('files:add-paths', paths),
  addFileBuffer: (name, data) => ipcRenderer.invoke('files:add-buffer', { name, data }),
  pickFiles: () => ipcRenderer.invoke('files:pick'),
  openFile: (id) => ipcRenderer.invoke('files:open', id),
  revealFile: (id) => ipcRenderer.send('files:reveal', id),
  maxFileSize: () => ipcRenderer.sendSync('files:max'),
  onSystemTheme: (cb) => ipcRenderer.on('theme:system-changed', (_e, dark) => cb(dark)),
});
