// Stick Pick — расписание напоминаний и разбор времени из текста.
// Один и тот же файл используется в окне и в главном процессе.
(function (root) {
  'use strict';

  const DAY_SHORT = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
  const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0]; // понедельник первым
  const MIN = 60 * 1000;

  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

  function splitTime(time) {
    const [h, m] = String(time || '0:0').split(':').map(Number);
    return [h || 0, m || 0];
  }
  function at(day, time) {
    const [h, m] = splitTime(time);
    return new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m);
  }
  function fromYmd(s) {
    const [y, mo, d] = String(s).split('-').map(Number);
    return new Date(y, (mo || 1) - 1, d || 1);
  }

  // Все времена напоминания по порядку. Раньше было одно поле time, теперь times — список.
  function timesOf(rem) {
    if (!rem) return [];
    const list = Array.isArray(rem.times) && rem.times.length ? rem.times : rem.time ? [rem.time] : [];
    return [...new Set(list)].sort();
  }
  const hhmm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

  function daysOf(rem) {
    if (!rem) return [];
    if (rem.repeat === 'daily') return [0, 1, 2, 3, 4, 5, 6];
    if (rem.repeat === 'weekdays') return [1, 2, 3, 4, 5];
    if (rem.repeat === 'days') return rem.days || [];
    return [];
  }

  // Бывает ли напоминание в этот день
  function occursOn(rem, day) {
    if (!rem) return false;
    if (rem.repeat === 'once') return rem.date === ymd(day);
    return daysOf(rem).includes(day.getDay());
  }

  // Ближайший момент срабатывания не раньше `from`. Для разового — его время, даже если прошло.
  function nextOccurrence(rem, from = new Date()) {
    const times = timesOf(rem);
    if (!times.length) return null;
    if (rem.repeat === 'once') {
      if (!rem.date) return null;
      const all = times.map((t) => at(fromYmd(rem.date), t));
      return all.find((w) => w >= from) || all[all.length - 1];
    }
    const days = daysOf(rem);
    if (!days.length) return null;
    for (let i = 0; i <= 7; i++) {
      const day = addDays(from, i);
      if (!days.includes(day.getDay())) continue;
      for (const t of times) {
        const when = at(day, t);
        if (when >= from) return when;
      }
    }
    return null;
  }

  // Срабатывания сегодня
  function todayOccurrences(rem, now = new Date()) {
    return occursOn(rem, now) ? timesOf(rem).map((t) => at(now, t)) : [];
  }
  function todayOccurrence(rem, now = new Date()) {
    return todayOccurrences(rem, now)[0] || null;
  }

  function repeatLabel(rem) {
    if (!rem) return '';
    if (rem.repeat === 'daily') return 'каждый день';
    if (rem.repeat === 'weekdays') return 'по будням';
    if (rem.repeat === 'days') {
      const d = rem.days || [];
      if (d.length === 7) return 'каждый день';
      if (d.length === 2 && d.includes(0) && d.includes(6)) return 'по выходным';
      return WEEK_ORDER.filter((x) => d.includes(x)).map((x) => DAY_SHORT[x]).join(', ');
    }
    return '';
  }

  function plural(n, one, few, many) {
    const a = Math.abs(n) % 100, b = a % 10;
    if (a > 10 && a < 20) return many;
    if (b > 1 && b < 5) return few;
    if (b === 1) return one;
    return many;
  }

  function inWords(ms) {
    const m = Math.max(1, Math.round(ms / MIN));
    if (m < 60) return `через ${m} ${plural(m, 'минуту', 'минуты', 'минут')}`;
    const h = Math.floor(m / 60), r = m % 60;
    if (!r) return `через ${h} ${plural(h, 'час', 'часа', 'часов')}`;
    return `через ${h} ч ${r} мин`;
  }

  // Состояние напоминания для метки в списке
  function status(task, now = new Date()) {
    const rem = task && task.reminder;
    const times = timesOf(rem);
    if (!times.length) return null;
    const res = { time: times[0], more: times.length - 1, repeat: repeatLabel(rem), kind: 'normal', hint: '' };
    if (task.done) return res;

    // все сегодняшние времена прошли, а задача не отмечена — просрочено
    const today = rem.repeat === 'once'
      ? (rem.date ? times.map((t) => at(fromYmd(rem.date), t)) : [])
      : todayOccurrences(rem, now);
    const upcomingToday = today.filter((w) => w >= now);
    if (today.length && !upcomingToday.length && (rem.repeat !== 'once' || today[today.length - 1] < now)) {
      res.time = hhmm(today[today.length - 1]);
      res.kind = 'late'; res.hint = 'просрочено'; return res;
    }

    const next = nextOccurrence(rem, now);
    if (!next) return res;
    res.time = hhmm(next);
    const diff = next - now;
    if (diff <= 30 * MIN) { res.kind = 'soon'; res.hint = diff < MIN ? 'сейчас' : inWords(diff); return res; }
    const dayDiff = Math.round((startOfDay(next) - startOfDay(now)) / (24 * 60 * MIN));
    if (dayDiff === 1) res.prefix = 'завтра';
    else if (dayDiff > 1 && dayDiff < 7) res.prefix = DAY_SHORT[next.getDay()];
    else if (dayDiff >= 7) res.prefix = `${next.getDate()}.${pad(next.getMonth() + 1)}`;
    return res;
  }

  // ---------- разбор «позвонить маме в 18:00» ----------
  const DAY_WORDS = [
    [/^пон|^пн/, 1], [/^вт/, 2], [/^ср/, 3], [/^чет|^чт/, 4], [/^пят|^пт/, 5], [/^суб|^сб/, 6], [/^вос|^вс/, 0],
  ];
  const DAY_TOKEN = '(?:понедельник\\S*|вторник\\S*|сред\\S*|четверг\\S*|пятниц\\S*|суббот\\S*|воскресень\\S*|пн|вт|ср|чт|пт|сб|вс)';
  const B = '(?<![\\p{L}\\d])';  // граница слова для кириллицы
  const E = '(?![\\p{L}\\d])';

  function dayNum(word) {
    const w = word.toLowerCase();
    for (const [re, n] of DAY_WORDS) if (re.test(w)) return n;
    return null;
  }

  function parseQuick(input, now = new Date()) {
    let text = ' ' + input + ' ';
    let repeat = null, days = null, time = null, date = null;
    const cut = (re, fn) => {
      const m = text.match(re);
      if (!m) return false;
      if (fn(m) === false) return false;
      text = text.slice(0, m.index) + ' ' + text.slice(m.index + m[0].length);
      return true;
    };

    // повторы
    cut(new RegExp(`${B}(?:каждый\\s+день|ежедневно)${E}`, 'iu'), () => { repeat = 'daily'; }) ||
    cut(new RegExp(`${B}(?:по\\s+будням|в\\s+будни)${E}`, 'iu'), () => { repeat = 'weekdays'; }) ||
    cut(new RegExp(`${B}(?:по\\s+выходным|в\\s+выходные)${E}`, 'iu'), () => { repeat = 'days'; days = [6, 0]; }) ||
    cut(new RegExp(`${B}(?:по|кажд(?:ый|ую|ое))\\s+(${DAY_TOKEN}(?:\\s*(?:,|и)\\s*${DAY_TOKEN})*)${E}`, 'iu'), (m) => {
      const list = m[1].split(/\s*(?:,|\sи\s)\s*/u).map(dayNum).filter((x) => x !== null);
      if (!list.length) return false;
      repeat = 'days'; days = [...new Set(list)];
    });

    // «через 30 минут», «через час», «через полчаса», «через 2 часа»
    cut(new RegExp(`${B}через\\s+(полчаса|час|(\\d{1,3})\\s*(мин\\S*|м|час\\S*|ч))${E}`, 'iu'), (m) => {
      let mins;
      if (/^полчаса$/i.test(m[1])) mins = 30;
      else if (/^час$/i.test(m[1])) mins = 60;
      else mins = Number(m[2]) * (/^ч/i.test(m[3]) ? 60 : 1);
      if (!mins || mins > 24 * 60) return false;
      const when = new Date(now.getTime() + mins * MIN);
      time = `${pad(when.getHours())}:${pad(when.getMinutes())}`;
      date = ymd(when);
    });

    // «завтра», «послезавтра», «в понедельник», «15 декабря»
    let tomorrow = false;
    let dayPicked = null;
    if (!time) {
      cut(new RegExp(`${B}послезавтра${E}`, 'iu'), () => { dayPicked = addDays(now, 2); }) ||
      cut(new RegExp(`${B}завтра${E}`, 'iu'), () => { tomorrow = true; }) ||
      cut(new RegExp(`${B}(?:в|во)\\s+(${DAY_TOKEN})${E}`, 'iu'), (m) => {
        const wd = dayNum(m[1]);
        if (wd === null) return false;
        let diff = (wd - now.getDay() + 7) % 7;
        if (diff === 0) diff = 7; // «в понедельник», сказанное в понедельник, — через неделю
        dayPicked = addDays(now, diff);
      }) ||
      cut(new RegExp(`${B}(\\d{1,2})\\s+(январ|феврал|март|апрел|ма[яй]|июн|июл|август|сентябр|октябр|ноябр|декабр)\\S*${E}`, 'iu'), (m) => {
        const MON = ['январ', 'феврал', 'март', 'апрел', 'ма', 'июн', 'июл', 'август', 'сентябр', 'октябр', 'ноябр', 'декабр'];
        const key = m[2].toLowerCase();
        const mon = MON.findIndex((x) => key.startsWith(x));
        const d = Number(m[1]);
        if (mon < 0 || d < 1 || d > 31) return false;
        let day = new Date(now.getFullYear(), mon, d);
        if (day.getMonth() !== mon) return false;
        if (day < startOfDay(now)) day = new Date(now.getFullYear() + 1, mon, d);
        dayPicked = day;
      });
    }

    // несколько времён: «в 9 и 21», «в 9:00, 13:00 и 18:00»
    let times = null;
    if (!time) {
      const T = '\\d{1,2}(?:[:.]\\d{2})?';
      cut(new RegExp(`${B}(?:в|к)\\s+(${T}(?:\\s*(?:,|и)\\s*${T})+)${E}`, 'iu'), (m) => {
        const rest = m.input.slice(m.index + m[0].length);
        const list = m[1].split(/\s*(?:,|и)\s*/u).map((x) => {
          const [h, mi = '0'] = x.split(/[:.]/);
          return Number(h) <= 23 && Number(mi) <= 59 ? `${pad(Number(h))}:${pad(Number(mi))}` : null;
        });
        if (list.includes(null)) return false;
        // «в 3 и 4 экземплярах» — не время: без минут список должен стоять в конце фразы
        if (!/[:.]/.test(m[1]) && !/^\s*[,.!?;]?\s*$/.test(rest)) return false;
        times = [...new Set(list)].sort();
        time = times[0];
      });
    }

    // «в 18:30», «в 9 утра», «в 7 вечера», «в 18» в конце, «18:30»
    if (!time) {
      const ok = cut(new RegExp(`${B}(?:в|к)\\s+(\\d{1,2})(?:[:.](\\d{2}))?(?:\\s*(утра|дня|вечера|ночи|часов|часа|час|ч)${E})?${E}`, 'iu'), (m) => {
        let h = Number(m[1]); const mi = m[2] ? Number(m[2]) : 0; const part = (m[3] || '').toLowerCase();
        // «в 3 экземплярах» — не время: без минут и без «утра/вечера» число должно стоять в конце фразы
        const rest = m.input.slice(m.index + m[0].length);
        if (!m[2] && !part && !/^\s*[,.!?;]?\s*$/.test(rest)) return false;
        if (h > 23 || mi > 59) return false;
        if ((part === 'вечера' || (part === 'дня' && h < 6)) && h < 12) h += 12;
        if (part === 'ночи' && h === 12) h = 0;
        time = `${pad(h)}:${pad(mi)}`;
      }) || cut(new RegExp(`${B}(\\d{1,2}):(\\d{2})${E}`, 'u'), (m) => {
        const h = Number(m[1]), mi = Number(m[2]);
        if (h > 23 || mi > 59) return false;
        time = `${pad(h)}:${pad(mi)}`;
      });
      if (!ok && (tomorrow || dayPicked)) return null; // день без времени — оставляем текст как есть
    }

    if (!time && repeat) time = '09:00';
    if (!time) return null;

    text = text.replace(/\s+/g, ' ').replace(/[\s,;—–-]+$/u, '').replace(/^[\s,;—–-]+/u, '').trim();
    if (!text) return null;

    let reminder;
    if (repeat) reminder = { time, repeat, days: days || [] };
    else if (dayPicked) reminder = { time, repeat: 'once', days: [], date: ymd(dayPicked), datePicked: true };
    else {
      if (!date) {
        const base = tomorrow ? addDays(now, 1) : now;
        const last = times ? times[times.length - 1] : time;
        date = ymd(!tomorrow && at(now, last) <= now ? addDays(now, 1) : base);
      }
      reminder = { time, repeat: 'once', days: [], date, ...(tomorrow ? { datePicked: true } : {}) };
    }
    if (times && times.length > 1) reminder.times = times;
    return { text, reminder };
  }

  // Короткое описание напоминания: «завтра 9:00», «18:30, каждый день»
  function joinRu(list) {
    return list.length > 1 ? `${list.slice(0, -1).join(', ')} и ${list[list.length - 1]}` : list[0] || '';
  }
  function describe(rem, now = new Date()) {
    if (!rem || !timesOf(rem).length) return '';
    const t = joinRu(timesOf(rem).map((x) => x.replace(/^0(\d)/, '$1')));
    if (rem.repeat === 'once') {
      const d = fromYmd(rem.date);
      const diff = Math.round((startOfDay(d) - startOfDay(now)) / (24 * 60 * MIN));
      if (diff === 0) return `сегодня в ${t}`;
      if (diff === 1) return `завтра в ${t}`;
      const MG = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
      const year = d.getFullYear() !== now.getFullYear() ? ` ${d.getFullYear()}` : '';
      return `${DAY_SHORT[d.getDay()]}, ${d.getDate()} ${MG[d.getMonth()]}${year} в ${t}`;
    }
    return `${t}, ${repeatLabel(rem)}`;
  }

  // Последнее срабатывание не позже `now` (до 7 дней назад)
  function lastOccurrence(rem, now = new Date()) {
    const times = timesOf(rem).slice().reverse();
    if (!times.length) return null;
    if (rem.repeat === 'once') {
      if (!rem.date) return null;
      return times.map((t) => at(fromYmd(rem.date), t)).find((w) => w <= now) || null;
    }
    const days = daysOf(rem);
    for (let i = 0; i <= 7; i++) {
      const day = addDays(now, -i);
      if (!days.includes(day.getDay())) continue;
      for (const t of times) {
        const when = at(day, t);
        if (when <= now) return when;
      }
    }
    return null;
  }

  // Какие напоминания пора показать.
  // fired: { [taskId]: ключ последнего показанного срабатывания }, snooze: { [taskId]: время в мс }
  function dueReminders(tasks, fired = {}, snooze = {}, now = new Date()) {
    const out = [];
    for (const t of tasks || []) {
      const rem = t.reminder;
      if (t.done || !timesOf(rem).length) continue;
      if (snooze[t.id]) {
        if (snooze[t.id] <= now.getTime()) out.push({ task: t, key: fired[t.id], when: new Date(snooze[t.id]), snoozed: true, missed: false });
        continue;
      }
      const occ = lastOccurrence(rem, now);
      if (!occ) continue;
      const setAt = rem.setAt || t.createdAt || 0;
      if (occ.getTime() < setAt - 60 * 1000) continue; // напоминание поставили уже после этого времени
      const key = `${ymd(occ)} ${hhmm(occ)}`;
      if (fired[t.id] === key) continue;
      out.push({ task: t, key, when: occ, snoozed: false, missed: now - occ > 2 * MIN });
    }
    return out;
  }

  const api = { timesOf, todayOccurrences, joinRu, lastOccurrence, dueReminders, DAY_SHORT, WEEK_ORDER, ymd, at, fromYmd, startOfDay, addDays, occursOn, nextOccurrence,
    todayOccurrence, repeatLabel, status, parseQuick, describe, plural };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Schedule = api;
})(typeof window !== 'undefined' ? window : globalThis);
