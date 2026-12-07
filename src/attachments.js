// Вложения в заметках: программа хранит у себя копию каждого файла,
// поэтому вложение не пропадёт, если оригинал удалят или переместят.
//
//   attachments/<id>/<имя файла>   сам файл
//   attachments/<id>/.thumb.png    маленькая картинка для фото
//   attachments/.orphans.json      файлы, которые больше ни в одной задаче (с какого момента)
const fs = require('fs');
const path = require('path');

const MAX_SIZE = 100 * 1024 * 1024; // 100 МБ на файл
const KEEP_ORPHANS_DAYS = 7;
const THUMB = '.thumb.png';
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp', '.ico', '.tif', '.tiff']);
const ID_RE = /^[a-z0-9]{6,32}$/;

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

// Имя, которое Windows точно примет
function safeName(name) {
  let n = String(name || '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '').trim();
  if (!n || /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(n)) n = `файл${n ? '_' + n : ''}`;
  if (n.length > 120) {
    const ext = path.extname(n).slice(0, 12);
    n = n.slice(0, 120 - ext.length) + ext;
  }
  return n;
}

class Attachments {
  constructor(dir, { nativeImage } = {}) {
    this.dir = dir;
    this.nativeImage = nativeImage;
    this.orphansFile = path.join(dir, '.orphans.json');
  }

  folder(id) {
    if (!ID_RE.test(String(id))) throw new Error('bad attachment id');
    return path.join(this.dir, id);
  }

  // Полный путь к файлу вложения (или null, если его уже нет)
  filePath(id) {
    try {
      const dir = this.folder(id);
      const name = fs.readdirSync(dir).find((f) => f !== THUMB);
      return name ? path.join(dir, name) : null;
    } catch { return null; }
  }

  thumbPath(id) {
    try {
      const p = path.join(this.folder(id), THUMB);
      return fs.existsSync(p) ? p : null;
    } catch { return null; }
  }

  // Добавить файл с диска. Возвращает описание для задачи или { error }
  addPath(src) {
    let st;
    try { st = fs.statSync(src); } catch { return { error: 'notfound', name: path.basename(src) }; }
    const name = path.basename(src);
    if (st.isDirectory()) return { error: 'folder', name };
    if (st.size > MAX_SIZE) return { error: 'big', name, size: st.size };
    return this.write(name, (dest) => fs.copyFileSync(src, dest), st.size);
  }

  // Добавить файл из буфера обмена или перетаскивания без пути на диске
  addBuffer(name, buf) {
    const data = Buffer.from(buf);
    if (data.length > MAX_SIZE) return { error: 'big', name, size: data.length };
    return this.write(name, (dest) => fs.writeFileSync(dest, data), data.length);
  }

  write(name, put, size) {
    const id = uid();
    const dir = path.join(this.dir, id);
    const file = path.join(dir, safeName(name));
    try {
      fs.mkdirSync(dir, { recursive: true });
      put(file);
    } catch (e) {
      fs.rmSync(dir, { recursive: true, force: true });
      return { error: 'write', name, message: e.message };
    }
    const meta = { id, name: path.basename(file), size, addedAt: Date.now() };
    if (this.makeThumb(file, dir)) meta.image = true;
    return meta;
  }

  makeThumb(file, dir) {
    if (!this.nativeImage || !IMAGE_EXT.has(path.extname(file).toLowerCase())) return false;
    try {
      const img = this.nativeImage.createFromPath(file);
      if (img.isEmpty()) return false;
      const { width, height } = img.getSize();
      const k = Math.min(1, 240 / Math.max(width, height));
      const small = k < 1 ? img.resize({ width: Math.round(width * k), height: Math.round(height * k), quality: 'good' }) : img;
      fs.writeFileSync(path.join(dir, THUMB), small.toPNG());
      return true;
    } catch { return false; }
  }

  // Удаляем файлы, которых нет ни в одной задаче дольше 7 дней.
  // Пока не прошло 7 дней, удалённую задачу можно вернуть вместе с файлами.
  cleanup(tasks, now = Date.now()) {
    let ids;
    try { ids = fs.readdirSync(this.dir).filter((f) => ID_RE.test(f)); } catch { return { removed: 0 }; }
    const used = new Set();
    for (const t of tasks || []) for (const f of t.files || []) used.add(f.id);
    let orphans = {};
    try { orphans = JSON.parse(fs.readFileSync(this.orphansFile, 'utf8')) || {}; } catch {}
    const next = {};
    let removed = 0;
    for (const id of ids) {
      if (used.has(id)) continue;
      const since = orphans[id] || now;
      if (now - since > KEEP_ORPHANS_DAYS * 864e5) {
        fs.rmSync(path.join(this.dir, id), { recursive: true, force: true });
        removed += 1;
      } else next[id] = since;
    }
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      fs.writeFileSync(this.orphansFile, JSON.stringify(next));
    } catch {}
    return { removed, waiting: Object.keys(next).length };
  }
}

module.exports = { Attachments, safeName, MAX_SIZE, ID_RE };
