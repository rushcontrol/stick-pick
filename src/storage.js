// Stick Pick — хранение задач и настроек.
// Главное правило: данные пользователя никогда не теряются молча.
//  • запись атомарная (временный файл → переименование);
//  • раз в день — копия в папку backups (храним 7 последних);
//  • перед запуском новой версии программы — отдельная копия;
//  • если файл повреждён — он откладывается в сторону, а данные берутся из свежей копии;
//  • старые форматы данных переводятся в новый по шагам (migrate).
const fs = require('fs');
const path = require('path');

const SCHEMA_VERSION = 1; // увеличивать при изменении формата и добавлять шаг в MIGRATIONS
const DAILY_KEEP = 7;
const UPDATE_KEEP = 5;

// MIGRATIONS[n] переводит данные из версии n в n+1
const MIGRATIONS = {
  // 1: (d) => { d.tasks.forEach((t) => { t.priority ??= 0; }); return d; },
};

const DEFAULTS = {
  version: SCHEMA_VERSION,
  appVersion: null,
  tasks: [],
  settings: { theme: 'system', doneCollapsed: false },
  window: { width: 380, height: 720 },
  app: { autostart: true, trayHintShown: false, firstRunDone: false },
  dock: { docked: false, edge: 'right', width: 360 },
  fired: {},
  snooze: {},
};

const pad = (n) => String(n).padStart(2, '0');
function stamp(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
}
const today = () => stamp().slice(0, 10);

class Storage {
  constructor(dir) {
    this.dir = dir;
    this.file = path.join(dir, 'stickpick.json');
    this.backupDir = path.join(dir, 'backups');
    this.recovered = null; // если пришлось восстанавливать — откуда
  }

  // ---------- чтение ----------
  parse(file) {
    const raw = fs.readFileSync(file, 'utf8');
    const d = JSON.parse(raw);
    if (!d || typeof d !== 'object' || !Array.isArray(d.tasks)) throw new Error('неверный формат');
    return d;
  }

  backups() {
    try {
      return fs.readdirSync(this.backupDir)
        .filter((f) => f.endsWith('.json'))
        .map((f) => ({ f, t: fs.statSync(path.join(this.backupDir, f)).mtimeMs }))
        .sort((a, b) => b.t - a.t)
        .map((x) => path.join(this.backupDir, x.f));
    } catch { return []; }
  }

  load() {
    fs.mkdirSync(this.dir, { recursive: true });
    let d = null;
    if (fs.existsSync(this.file)) {
      try {
        d = this.parse(this.file);
      } catch (err) {
        // откладываем повреждённый файл, чтобы его можно было спасти вручную
        const broken = path.join(this.dir, `stickpick.broken-${stamp()}.json`);
        try { fs.renameSync(this.file, broken); } catch {}
        console.error('Файл задач повреждён:', err.message, '→', broken);
        for (const b of this.backups()) {
          try { d = this.parse(b); this.recovered = path.basename(b); break; } catch {}
        }
        if (!d) this.recovered = 'none';
      }
    } else {
      // файла нет: может быть, его удалили, а копии остались
      const b = this.backups()[0];
      if (b) { try { d = this.parse(b); this.recovered = path.basename(b); } catch {} }
    }
    return this.normalize(this.migrate(d || {}));
  }

  migrate(d) {
    let v = Number(d.version) || 1;
    if (v > SCHEMA_VERSION) {
      // данные от более новой версии программы — не трогаем формат, но сохраняем копию
      this.backup('newer-format');
      return d;
    }
    if (v < SCHEMA_VERSION) this.backup(`before-migration-v${v}`);
    while (v < SCHEMA_VERSION) {
      d = (MIGRATIONS[v] || ((x) => x))(d);
      v += 1;
    }
    d.version = SCHEMA_VERSION;
    return d;
  }

  normalize(d) {
    const out = { ...structuredClone(DEFAULTS), ...d };
    for (const k of ['settings', 'window', 'app', 'dock']) out[k] = { ...DEFAULTS[k], ...(d[k] || {}) };
    out.tasks = Array.isArray(d.tasks) ? d.tasks : [];
    out.fired = d.fired && typeof d.fired === 'object' ? d.fired : {};
    out.snooze = d.snooze && typeof d.snooze === 'object' ? d.snooze : {};
    return out;
  }

  // ---------- запись ----------
  save(d) {
    fs.mkdirSync(this.dir, { recursive: true });
    const tmp = this.file + '.tmp';
    const fd = fs.openSync(tmp, 'w');
    try {
      fs.writeSync(fd, JSON.stringify(d, null, 2));
      fs.fsyncSync(fd); // данные точно на диске, прежде чем заменить старый файл
    } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, this.file);
    this.dailyBackup();
  }

  // ---------- копии ----------
  backup(reason) {
    if (!fs.existsSync(this.file)) return null;
    fs.mkdirSync(this.backupDir, { recursive: true });
    const dest = path.join(this.backupDir, `${reason}_${stamp()}.json`);
    fs.copyFileSync(this.file, dest);
    return dest;
  }

  dailyBackup() {
    const name = `daily_${today()}.json`;
    const dest = path.join(this.backupDir, name);
    if (fs.existsSync(dest) || !fs.existsSync(this.file)) return;
    try {
      // не копируем пустой список поверх содержательных копий
      const d = this.parse(this.file);
      if (!d.tasks.length && this.backups().length) return;
      fs.mkdirSync(this.backupDir, { recursive: true });
      fs.copyFileSync(this.file, dest);
      this.prune('daily_', DAILY_KEEP);
    } catch (err) { console.error('backup failed', err); }
  }

  // копия перед первым запуском новой версии программы
  versionBackup(prevVersion, newVersion) {
    if (!prevVersion || prevVersion === newVersion) return;
    this.backup(`before-${newVersion}-from-${prevVersion}`);
    this.prune('before-', UPDATE_KEEP);
  }

  prune(prefix, keep) {
    try {
      fs.readdirSync(this.backupDir).filter((f) => f.startsWith(prefix)).sort().reverse().slice(keep)
        .forEach((f) => fs.unlinkSync(path.join(this.backupDir, f)));
    } catch {}
  }
}

module.exports = { Storage, SCHEMA_VERSION };
