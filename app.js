/* =========================================================
   Sổ Tay – app.js
   Ghi chú • Nhắc hẹn • Note nhanh — chạy offline, dữ liệu lưu trong IndexedDB.
   Cấu trúc file:
     1. Tiện ích chung        7. Màn Ghi chú
     2. IndexedDB             8. Màn Nhắc hẹn
     3. Trạng thái & mẫu dữ liệu  9. Màn Tiện ích (lưu trữ, thùng rác, sao lưu)
     4. Thao tác dữ liệu      10. Bottom sheet & trình soạn thảo
     5. Điều hướng & thanh trên  11. Bộ máy nhắc hẹn (thông báo, âm thanh, rung)
     6. Màn Note nhanh        12. Service Worker, cài app, khởi động
   ========================================================= */
'use strict';

/* =========================================================
   1. TIỆN ÍCH CHUNG
   ========================================================= */
const $ = (id) => document.getElementById(id);
const pad2 = (n) => String(n).padStart(2, '0');
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

/** Chống chèn mã: mọi nội dung người dùng nhập đều đi qua esc() trước khi đưa vào HTML */
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Ngày giờ lưu dạng chuỗi giờ địa phương "YYYY-MM-DDTHH:mm" để không lệch múi giờ */
const toLocalISO = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
const parseLocal = (s) => {
  if (!s || typeof s !== 'string') return null;
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  return isNaN(d) ? null : d;
};
const startOfDay = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const dayDiff = (d) => Math.round((startOfDay(d) - startOfDay(new Date())) / 864e5);
const WEEKDAYS = ['CN', 'Th 2', 'Th 3', 'Th 4', 'Th 5', 'Th 6', 'Th 7'];

/** "Hôm nay 14:30", "Ngày mai 08:00", "Th 2, 03/12 09:00" */
function fmtDue(s) {
  const d = parseLocal(s);
  if (!d) return 'Chưa đặt giờ';
  const t = fmtClock(d);
  const diff = dayDiff(d);
  if (diff === 0) return `Hôm nay ${t}`;
  if (diff === 1) return `Ngày mai ${t}`;
  if (diff === -1) return `Hôm qua ${t}`;
  const y = d.getFullYear() !== new Date().getFullYear() ? `/${d.getFullYear()}` : '';
  return `${WEEKDAYS[d.getDay()]}, ${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}${y} ${t}`;
}
/** "vừa xong", "5 phút trước", "hôm qua", "12/11" */
function fmtAgo(ts) {
  const s = (Date.now() - ts) / 1000;
  if (s < 60) return 'vừa xong';
  if (s < 3600) return `${Math.floor(s / 60)} phút trước`;
  if (s < 86400 && dayDiff(new Date(ts)) === 0) return `${Math.floor(s / 3600)} giờ trước`;
  const d = new Date(ts);
  if (dayDiff(d) === -1) return 'hôm qua';
  return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()}`;
}
/** "quá hạn 2 giờ", "quá hạn 3 ngày" */
function fmtLate(s) {
  const d = parseLocal(s); if (!d) return '';
  const m = Math.floor((Date.now() - d) / 6e4);
  if (m < 60) return `quá hạn ${Math.max(m, 1)} phút`;
  if (m < 1440) return `quá hạn ${Math.floor(m / 60)} giờ`;
  return `quá hạn ${Math.floor(m / 1440)} ngày`;
}

function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
/** Rung nhẹ – im lặng nếu máy/trình duyệt không hỗ trợ */
function vibrate(p) {
  try {
    if (state.settings && state.settings.vibrate === false) return; // tắt trong Cài đặt
    if (navigator.vibrate) navigator.vibrate(p);
  } catch (e) { /* bỏ qua */ }
}
const clone = (o) => (typeof structuredClone === 'function' ? structuredClone(o) : JSON.parse(JSON.stringify(o)));
/** Tự giãn chiều cao ô textarea theo nội dung */
function autosize(el) { el.style.height = 'auto'; el.style.height = el.scrollHeight + 'px'; }
const icon = (name) => `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`;

/* =========================================================
   2. INDEXEDDB – lưu toàn bộ dữ liệu trên máy
   ========================================================= */
const DB_NAME = 'sotay-db';
const DB_VERSION = 1;
let db = null;          // kết nối IndexedDB
let dbFailed = false;   // true nếu trình duyệt chặn IndexedDB (ví dụ chế độ ẩn danh cũ)

function openDB() {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) return reject(new Error('Trình duyệt không hỗ trợ IndexedDB'));
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains('items')) {
        const s = d.createObjectStore('items', { keyPath: 'id' });
        s.createIndex('type', 'type');
      }
      if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta', { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('IndexedDB đang bị một tab khác giữ'));
  });
}
/** Chạy một giao dịch; fn nhận object store và có thể trả về request để lấy kết quả */
function tx(store, mode, fn) {
  if (!db) return Promise.resolve(undefined);
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    let result;
    const r = fn(t.objectStore(store));
    if (r) r.onsuccess = () => { result = r.result; };
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Giao dịch bị huỷ'));
  });
}
const dbAll = () => tx('items', 'readonly', (s) => s.getAll());
const dbPut = (it) => tx('items', 'readwrite', (s) => s.put(it));
const dbPutMany = (arr) => tx('items', 'readwrite', (s) => { arr.forEach((it) => s.put(it)); });
const dbDelete = (id) => tx('items', 'readwrite', (s) => s.delete(id));
const dbDeleteMany = (ids) => tx('items', 'readwrite', (s) => { ids.forEach((id) => s.delete(id)); });
const dbClear = () => tx('items', 'readwrite', (s) => s.clear());
const metaGet = (k) => tx('meta', 'readonly', (s) => s.get(k)).then((r) => (r ? r.value : undefined));
const metaSet = (k, v) => tx('meta', 'readwrite', (s) => s.put({ key: k, value: v }));

/* =========================================================
   3. TRẠNG THÁI & DỮ LIỆU MẪU
   ========================================================= */
const COLORS = ['default', 'yellow', 'orange', 'green', 'blue', 'purple', 'pink', 'gray'];
const COLOR_NAMES = { default: 'Mặc định', yellow: 'Vàng', orange: 'Cam', green: 'Xanh lá', blue: 'Xanh dương', purple: 'Tím', pink: 'Hồng', gray: 'Xám' };
const PRESET_TAGS = ['Công việc', 'Cá nhân', 'Quan trọng', 'Ý tưởng'];
const PRIORITY = { high: 'Cao', med: 'Trung bình', low: 'Thấp' };
const PRIO_ORDER = { high: 0, med: 1, low: 2 };
const REPEAT = { none: 'Không lặp', daily: 'Hằng ngày', weekly: 'Hằng tuần', monthly: 'Hằng tháng' };
const TYPE_NAME = { quick: 'Note nhanh', note: 'Ghi chú', reminder: 'Nhắc hẹn' };
const TYPE_ICON = { quick: 'bolt', note: 'note', reminder: 'bell' };

const state = {
  items: [],            // bản sao trong bộ nhớ của toàn bộ dữ liệu IndexedDB
  tab: 'quick',         // quick | notes | rem | more
  query: '',
  noteFilter: 'all',    // all | pinned | tag:<tên>
  remFilter: 'all',     // all | today | upcoming | overdue | done
  moreFilter: 'settings', // settings | tools | archive | trash
  noteView: 'grid',     // grid | list (theo Cài đặt)
  remView: 'list',      // list | cal (lịch tháng)
  padId: null,          // id của note nhanh đang soạn trong ô nhập
  settings: {},         // cài đặt người dùng (nạp từ IndexedDB khi khởi động)
  privateUnlocked: false, // đã nhập PIN để xem ghi chú riêng tư trong phiên này
  backupDue: false,     // đã đến hạn nhắc sao lưu
};

/** Tạo một mục mới với đầy đủ trường mặc định */
function makeItem(type, extra = {}) {
  const now = Date.now();
  return Object.assign({
    id: uid(), type,
    title: '', body: '', checklist: [], color: 'default', tags: [], pinned: false,
    private: false,       // ghi chú riêng tư: cần mã PIN để xem
    images: [],           // ảnh đính kèm đã nén: [{ id, data, w, h, size }]
    status: 'active',     // active | archived | trashed
    prevStatus: null, trashedAt: null,
    due: null, priority: 'med', repeat: 'none', done: false, doneAt: null, notifiedFor: null,
    createdAt: now, updatedAt: now,
  }, extra);
}

/** Dữ liệu mẫu cho lần mở đầu tiên */
function sampleItems() {
  const now = new Date();
  const inMin = (m) => toLocalISO(new Date(Date.now() + m * 6e4));
  const tomorrow8 = new Date(now); tomorrow8.setDate(now.getDate() + 1); tomorrow8.setHours(8, 0, 0, 0);
  const ago = (h) => Date.now() - h * 3600e3;
  return [
    makeItem('quick', { body: 'Ý tưởng: gom các lỗi hay gặp ngoài hiện trường thành một bảng tra nhanh cho cả đội.', createdAt: ago(1), updatedAt: ago(1) }),
    makeItem('note', {
      title: 'Chuẩn bị họp giao ban tuần', color: 'yellow', pinned: true, tags: ['Công việc', 'Quan trọng'],
      body: 'Mang số liệu tuần này, chốt 3 việc ưu tiên cho tuần sau.',
      checklist: [
        { id: uid(), text: 'Tổng hợp chỉ số đúng hẹn', done: true },
        { id: uid(), text: 'Danh sách việc phát sinh trong tuần', done: false },
        { id: uid(), text: 'Phân công trực cuối tuần', done: false },
      ], createdAt: ago(20), updatedAt: ago(3),
    }),
    makeItem('note', {
      title: 'Đi chợ cuối tuần', color: 'green', tags: ['Cá nhân'],
      checklist: [
        { id: uid(), text: 'Rau, trái cây', done: false },
        { id: uid(), text: 'Sữa cho bé', done: false },
        { id: uid(), text: 'Pin AA', done: true },
      ], createdAt: ago(30), updatedAt: ago(26),
    }),
    makeItem('reminder', { title: 'Nộp báo cáo tuần', body: 'Gửi file tổng hợp cho quản lý.', due: inMin(-120), priority: 'high', notifiedFor: inMin(-120), createdAt: ago(48), updatedAt: ago(48) }),
    makeItem('reminder', { title: 'Thử chuông nhắc hẹn 🔔', body: 'Nhắc hẹn mẫu: sẽ đổ chuông sau khoảng 2 phút. Hãy thử nút Hoàn thành hoặc Hoãn.', due: inMin(2), priority: 'med' }),
    makeItem('reminder', { title: 'Xem lại danh sách việc đầu ngày', due: toLocalISO(tomorrow8), priority: 'low', repeat: 'daily' }),
  ];
}

/** Chuẩn hoá một mục (dùng khi đọc file sao lưu) – loại bỏ dữ liệu sai kiểu */
function normalizeItem(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id) return null;
  if (!['quick', 'note', 'reminder'].includes(raw.type)) return null;
  const str = (v, max = 20000) => (typeof v === 'string' ? v.slice(0, max) : '');
  const num = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d);
  const it = makeItem(raw.type, { id: raw.id.slice(0, 64) });
  it.title = str(raw.title, 500);
  it.body = str(raw.body);
  it.checklist = Array.isArray(raw.checklist)
    ? raw.checklist.filter((c) => c && typeof c.text === 'string').slice(0, 500)
      .map((c) => ({ id: typeof c.id === 'string' ? c.id : uid(), text: c.text.slice(0, 1000), done: !!c.done }))
    : [];
  it.color = COLORS.includes(raw.color) ? raw.color : 'default';
  it.tags = Array.isArray(raw.tags) ? [...new Set(raw.tags.filter((t) => typeof t === 'string' && t.trim()).map((t) => t.trim().slice(0, 40)))].slice(0, 20) : [];
  it.pinned = !!raw.pinned;
  it.private = !!raw.private;
  it.images = Array.isArray(raw.images)
    ? raw.images.filter((im) => im && typeof im.data === 'string' && /^data:image\/(jpeg|png|webp);base64,/.test(im.data) && im.data.length < 4e6).slice(0, 10)
      .map((im) => ({ id: typeof im.id === 'string' ? im.id : uid(), data: im.data, w: num(im.w, 0), h: num(im.h, 0), size: num(im.size, 0) }))
    : [];
  it.status = ['active', 'archived', 'trashed'].includes(raw.status) ? raw.status : 'active';
  it.prevStatus = ['active', 'archived'].includes(raw.prevStatus) ? raw.prevStatus : null;
  it.trashedAt = num(raw.trashedAt, it.status === 'trashed' ? Date.now() : null);
  it.due = parseLocal(raw.due) ? raw.due.slice(0, 16) : null;
  it.priority = PRIORITY[raw.priority] ? raw.priority : 'med';
  it.repeat = REPEAT[raw.repeat] ? raw.repeat : 'none';
  it.done = !!raw.done;
  it.doneAt = num(raw.doneAt, null);
  it.notifiedFor = typeof raw.notifiedFor === 'string' ? raw.notifiedFor : null;
  it.createdAt = num(raw.createdAt, Date.now());
  it.updatedAt = num(raw.updatedAt, it.createdAt);
  return it;
}

/* =========================================================
   4. THAO TÁC DỮ LIỆU
   ========================================================= */
const find = (id) => state.items.find((x) => x.id === id);

/** Lưu (thêm hoặc cập nhật) một mục: cập nhật bộ nhớ → vẽ lại → ghi IndexedDB */
async function saveItem(it, { touch = true, render: doRender = true } = {}) {
  if (touch) it.updatedAt = Date.now();
  const i = state.items.findIndex((x) => x.id === it.id);
  if (i < 0) state.items.push(it); else state.items[i] = it;
  if (doRender) render();
  try { await dbPut(it); } catch (e) { console.error(e); toast(e && e.name === 'QuotaExceededError' ? 'Bộ nhớ máy đã đầy – hãy xoá bớt ảnh' : 'Không lưu được vào bộ nhớ máy!'); }
  nativeSchedule(it);
  scheduleAutoSync();
}
async function purgeItem(id) {
  state.items = state.items.filter((x) => x.id !== id);
  render();
  try { await dbDelete(id); await addTombstones([id]); } catch (e) { console.error(e); }
  nativeCancel(id);
  scheduleAutoSync();
}

/** Chuyển vào thùng rác (có Hoàn tác) */
function trashItem(id, silent = false) {
  const it = find(id); if (!it) return;
  const before = clone(it);
  it.prevStatus = it.status === 'archived' ? 'archived' : 'active';
  it.status = 'trashed'; it.trashedAt = Date.now(); it.pinned = false;
  if (state.padId === id) resetPad();
  saveItem(it);
  vibrate([30, 40, 30]);
  if (!silent) toast(`Đã chuyển “${shortName(it)}” vào thùng rác`, 'Hoàn tác', () => saveItem(before));
}
function restoreItem(id) {
  const it = find(id); if (!it) return;
  it.status = it.prevStatus || 'active'; it.prevStatus = null; it.trashedAt = null;
  saveItem(it); toast(`Đã khôi phục “${shortName(it)}”`);
}
function archiveItem(id) {
  const it = find(id); if (!it) return;
  const before = clone(it);
  it.status = 'archived'; it.pinned = false;
  if (state.padId === id) resetPad();
  saveItem(it); toast('Đã lưu trữ', 'Hoàn tác', () => saveItem(before));
}
function unarchiveItem(id) {
  const it = find(id); if (!it) return;
  it.status = 'active'; saveItem(it); toast('Đã đưa về danh sách chính');
}
function shortName(it) {
  const s = (it.title || it.body || (it.checklist[0] && it.checklist[0].text) || TYPE_NAME[it.type]).replace(/\s+/g, ' ').trim();
  return s.length > 32 ? s.slice(0, 30) + '…' : s;
}
/** Tìm kiếm: tiêu đề, nội dung, checklist, tag. Gõ "#tag" để lọc riêng theo tag */
function matchQuery(it) {
  const q = state.query.trim().toLowerCase();
  if (!q) return true;
  if (it.private && state.settings.pinEnabled && !state.privateUnlocked) return false; // không lộ nội dung riêng tư khi tìm
  const tags = it.tags.map((t) => t.toLowerCase());
  if (q.startsWith('#')) { const t = q.slice(1); return tags.some((x) => x.includes(t)); }
  const hay = [it.title, it.body, ...it.checklist.map((c) => c.text), ...tags].join(' ').toLowerCase();
  return q.split(/\s+/).every((w) => hay.includes(w));
}
const isOverdue = (it) => it.type === 'reminder' && it.status === 'active' && !it.done && it.due && parseLocal(it.due) < new Date();
const active = (type) => state.items.filter((x) => x.type === type && x.status === 'active');

/** Ngày lặp tiếp theo (luôn ở tương lai). Hằng tháng giữ nguyên ngày, tự lùi về cuối tháng nếu tháng ngắn hơn */
function nextOccurrence(due, repeat) {
  const base = parseLocal(due) || new Date();
  const day = base.getDate();
  const d = new Date(base);
  let guard = 0;
  do {
    if (repeat === 'daily') d.setDate(d.getDate() + 1);
    else if (repeat === 'weekly') d.setDate(d.getDate() + 7);
    else if (repeat === 'monthly') {
      d.setDate(1); d.setMonth(d.getMonth() + 1);
      const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
      d.setDate(Math.min(day, last));
    } else break;
  } while (d <= new Date() && ++guard < 2000);
  return toLocalISO(d);
}

/** Đánh dấu hoàn thành. Việc lặp lại sẽ tự chuyển sang lần kế tiếp */
function completeReminder(id) {
  const it = find(id); if (!it) return;
  const before = clone(it);
  vibrate(25);
  if (it.done) { // bỏ đánh dấu
    it.done = false; it.doneAt = null; saveItem(it); return;
  }
  if (it.repeat !== 'none' && it.due) {
    it.due = nextOccurrence(it.due, it.repeat);
    it.notifiedFor = null;
    saveItem(it);
    toast(`Xong! Lần tới: ${fmtDue(it.due)}`, 'Hoàn tác', () => saveItem(before));
  } else {
    it.done = true; it.doneAt = Date.now();
    saveItem(it);
    toast('Đã hoàn thành ✓', 'Hoàn tác', () => saveItem(before));
  }
}
/** Hoãn: '15' phút, '60' phút, 'tomorrow' = 8:00 sáng mai */
function snoozeReminder(id, kind) {
  const it = find(id); if (!it) return;
  let d;
  if (kind === 'tomorrow') { d = new Date(); d.setDate(d.getDate() + 1); d.setHours(8, 0, 0, 0); }
  else d = new Date(Date.now() + (parseInt(kind, 10) || 15) * 6e4);
  it.due = toLocalISO(d); it.done = false; it.doneAt = null; it.notifiedFor = null;
  saveItem(it);
  toast(`Đã hoãn tới ${fmtDue(it.due)}`);
}

/* =========================================================
   5. ĐIỀU HƯỚNG & THANH TRÊN
   ========================================================= */
const TAB_TITLES = { quick: 'Note nhanh', notes: 'Ghi chú', rem: 'Nhắc hẹn', more: 'Cài đặt' };

function switchTab(tab) {
  if (!TAB_TITLES[tab]) tab = 'quick';
  state.tab = tab;
  document.querySelectorAll('.bottom-nav button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  ['quick', 'notes', 'rem', 'more'].forEach((t) => { $('view-' + t).hidden = t !== tab; });
  $('pageTitle').textContent = TAB_TITLES[tab];
  $('btnView').hidden = tab !== 'notes' && tab !== 'rem';
  $('fab').hidden = tab === 'more';
  updateViewButton(); updateGreeting();
  try { localStorage.setItem('sotay-tab', tab); } catch (e) { /* bỏ qua */ }
  render();
  window.scrollTo({ top: 0 });
}

/** Vẽ hàng chip lọc theo từng tab */
function renderChips() {
  const el = $('chips');
  const chip = (key, label, sel, n, cls = '') =>
    `<button class="chip ${cls}" role="tab" data-chip="${esc(key)}" aria-selected="${sel}">${esc(label)}${n !== undefined && n !== '' ? `<span class="n">${n}</span>` : ''}</button>`;
  if (state.tab === 'notes') {
    const notes = active('note');
    const tags = [...new Set([...PRESET_TAGS, ...notes.flatMap((n) => n.tags)])]
      .filter((t) => notes.some((n) => n.tags.includes(t)));
    el.innerHTML = chip('all', 'Tất cả', state.noteFilter === 'all', notes.length)
      + chip('pinned', 'Đã ghim', state.noteFilter === 'pinned', notes.filter((n) => n.pinned).length)
      + tags.map((t) => chip('tag:' + t, '#' + t, state.noteFilter === 'tag:' + t)).join('');
  } else if (state.tab === 'rem') {
    const r = active('reminder');
    const open = r.filter((x) => !x.done);
    const eod = new Date(); eod.setHours(23, 59, 59, 999);
    const today = open.filter((x) => { const d = parseLocal(x.due); return d && d >= new Date() && d <= eod; }).length;
    const overdue = open.filter(isOverdue).length;
    el.innerHTML = chip('all', 'Tất cả', state.remFilter === 'all', open.length)
      + chip('today', 'Hôm nay', state.remFilter === 'today', today)
      + chip('upcoming', 'Sắp tới', state.remFilter === 'upcoming')
      + chip('overdue', 'Quá hạn', state.remFilter === 'overdue', overdue || '', 'danger')
      + chip('done', 'Đã xong', state.remFilter === 'done', r.filter((x) => x.done).length);
  } else if (state.tab === 'more') {
    el.innerHTML = chip('settings', 'Cài đặt', state.moreFilter === 'settings')
      + chip('tools', 'Tiện ích', state.moreFilter === 'tools', state.backupDue ? '!' : '', state.backupDue ? 'danger' : '')
      + chip('archive', 'Lưu trữ', state.moreFilter === 'archive', state.items.filter((x) => x.status === 'archived').length)
      + chip('trash', 'Thùng rác', state.moreFilter === 'trash', state.items.filter((x) => x.status === 'trashed').length);
  } else el.innerHTML = '';
}

/** Cập nhật huy hiệu số việc quá hạn trên thanh điều hướng */
function updateBadge() {
  const n = active('reminder').filter(isOverdue).length;
  const b = $('remBadge');
  b.hidden = !n; b.textContent = n > 99 ? '99+' : n;
  try { if (navigator.setAppBadge) n ? navigator.setAppBadge(n) : navigator.clearAppBadge(); } catch (e) { /* bỏ qua */ }
}

/** Vẽ lại màn hiện tại */
function render() {
  renderChips();
  updateBadge();
  if (state.tab === 'quick') renderQuick();
  else if (state.tab === 'notes') renderNotes();
  else if (state.tab === 'rem') renderReminders();
  else renderMore();
}

function emptyState(iconName, title, text) {
  return `<div class="empty">${icon(iconName)}<b>${esc(title)}</b>${esc(text)}</div>`;
}

/* =========================================================
   6. MÀN NOTE NHANH
   ========================================================= */
const padEl = () => $('pad');

function setPadStatus(text, saved = false) {
  const s = $('padStatus'); s.textContent = text; s.classList.toggle('saved', saved);
}
function updatePadButtons() {
  const has = !!padEl().value.trim();
  $('padToNote').disabled = !has; $('padToRem').disabled = !has;
}
function resetPad() {
  state.padId = null; padEl().value = ''; autosize(padEl());
  setPadStatus('Tự động lưu khi gõ'); updatePadButtons();
}
/** Tự lưu ô Note nhanh sau 400ms ngừng gõ */
const savePad = debounce(async () => {
  const text = padEl().value;
  let it = state.padId ? find(state.padId) : null;
  if (!text.trim()) {
    // Xoá hết chữ → bỏ luôn note nháp rỗng
    if (it && it.type === 'quick') { await purgeItem(it.id); state.padId = null; }
    setPadStatus('Tự động lưu khi gõ');
    return;
  }
  if (!it || it.type !== 'quick' || it.status !== 'active') { it = makeItem('quick'); state.padId = it.id; }
  it.body = text;
  await saveItem(it);
  setPadStatus('✓ Đã lưu ' + new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }), true);
}, 400);

function renderQuick() {
  const list = active('quick').filter(matchQuery).sort((a, b) => b.updatedAt - a.updatedAt);
  $('quickCount').textContent = list.length ? `(${list.length})` : '';
  $('quickList').className = 'stack two';
  $('quickList').innerHTML = list.length ? list.map((q) => `
    <article class="qcard ${q.id === state.padId ? 'current' : ''}" data-id="${esc(q.id)}" data-act="edit-quick" data-swipe="${esc(q.id)}">
      <p>${esc(q.body)}</p>
      <div class="qcard-foot">
        <small>${fmtAgo(q.updatedAt)}</small>
        <div class="qcard-acts">
          <button class="link-btn" data-act="to-note" data-id="${esc(q.id)}">→ Ghi chú</button>
          <button class="link-btn" data-act="to-rem" data-id="${esc(q.id)}">→ Nhắc hẹn</button>
          <button class="icon-btn sm" data-act="share" data-id="${esc(q.id)}" aria-label="Chia sẻ">${icon('share')}</button>
          <button class="icon-btn sm" data-act="trash" data-id="${esc(q.id)}" aria-label="Xoá">${icon('trash')}</button>
        </div>
      </div>
    </article>`).join('')
    : emptyState('bolt', state.query ? 'Không tìm thấy' : 'Chưa có note nhanh', state.query ? 'Thử từ khoá khác.' : 'Gõ vào ô phía trên, app tự lưu ngay.');
}

/** Chuyển Note nhanh → Ghi chú: dòng đầu thành tiêu đề nếu đủ ngắn */
function quickToNote(id) {
  const q = find(id); if (!q) return;
  const lines = q.body.trim().split('\n');
  const first = lines[0].trim();
  const draft = clone(q);
  draft.type = 'note';
  if (lines.length > 1 && first.length <= 80) { draft.title = first; draft.body = lines.slice(1).join('\n').trim(); }
  else { draft.title = ''; draft.body = q.body.trim(); }
  openNoteEditor(draft, { converting: true });
}
/** Chuyển Note nhanh → Nhắc hẹn: gợi ý giờ hẹn là đầu giờ kế tiếp */
function quickToReminder(id) {
  const q = find(id); if (!q) return;
  const lines = q.body.trim().split('\n');
  const draft = clone(q);
  draft.type = 'reminder';
  draft.title = lines[0].trim().slice(0, 120);
  draft.body = lines.slice(1).join('\n').trim() || (lines[0].length > 120 ? q.body.trim() : '');
  const d = new Date(); d.setHours(d.getHours() + 1, 0, 0, 0);
  draft.due = toLocalISO(d);
  openReminderEditor(draft, { converting: true });
}

/* =========================================================
   7. MÀN GHI CHÚ
   ========================================================= */
function noteCardHTML(n) {
  // Ghi chú riêng tư đang khoá: chỉ hiện ổ khoá, không lộ nội dung
  if (n.private && state.settings.pinEnabled && !state.privateUnlocked) {
    return `<article class="ncard locked c-${esc(n.color)}" data-id="${esc(n.id)}" data-act="open-note" data-swipe="${esc(n.id)}">
      <svg class="lock-ic" aria-hidden="true"><use href="#i-lock"/></svg><h4>Ghi chú riêng tư</h4><p>Bấm và nhập mã PIN để xem</p>
      <small>${fmtAgo(n.updatedAt)}</small></article>`;
  }
  const cl = n.checklist;
  const shown = cl.slice(0, 6);
  const imgs = n.images || [];
  return `
  <article class="ncard c-${esc(n.color)}" data-id="${esc(n.id)}" data-act="open-note" data-swipe="${esc(n.id)}">
    ${imgs.length ? `<div class="ncard-img"><img src="${imgs[0].data}" alt="" loading="lazy">${imgs.length > 1 ? `<span>+${imgs.length - 1}</span>` : ''}</div>` : ''}
    ${n.pinned ? `<svg class="pin-mark" aria-label="Đã ghim"><use href="#i-pin"/></svg>` : ''}
    ${n.title ? `<h4>${esc(n.title)}</h4>` : ''}
    ${n.body ? `<p>${esc(n.body)}</p>` : ''}
    ${cl.length ? `<ul class="mini-check">${shown.map((c) => `
      <li class="${c.done ? 'done' : ''}">
        <button data-act="mini-check" data-id="${esc(n.id)}" data-cid="${esc(c.id)}" aria-label="Tích chọn"><span class="box">${c.done ? icon('check') : ''}</span></button>
        <span>${esc(c.text)}</span></li>`).join('')}
      ${cl.length > shown.length ? `<li class="more">+${cl.length - shown.length} mục khác</li>` : ''}
      </ul>` : ''}
    ${!n.title && !n.body && !cl.length && !imgs.length ? '<p><i>Ghi chú trống</i></p>' : ''}
    ${n.tags.length ? `<div class="tags">${n.tags.map((t) => `<span class="tag">#${esc(t)}</span>`).join('')}</div>` : ''}
    <div class="ncard-foot">
      <small>${n.private ? `${icon('lock')} ` : ''}${cl.length ? `${cl.filter((c) => c.done).length}/${cl.length} xong · ` : ''}${fmtAgo(n.updatedAt)}</small>
      ${cl.some((c) => !c.done) ? `<button class="mini-focus" data-act="focus" data-id="${esc(n.id)}" aria-label="Tập trung ${focus.workMin} phút">${icon('timer')}</button>` : ''}
    </div>
  </article>`;
}

function renderNotes() {
  let list = active('note').filter(matchQuery);
  if (state.noteFilter === 'pinned') list = list.filter((n) => n.pinned);
  else if (state.noteFilter.startsWith('tag:')) { const t = state.noteFilter.slice(4); list = list.filter((n) => n.tags.includes(t)); }
  list.sort((a, b) => (b.pinned - a.pinned) || (b.updatedAt - a.updatedAt));
  const el = $('notesList');
  if (!list.length) {
    el.innerHTML = emptyState('note', state.query ? 'Không tìm thấy' : 'Chưa có ghi chú', state.query ? 'Thử từ khoá hoặc #tag khác.' : 'Bấm nút + để viết ghi chú hoặc checklist.');
    return;
  }
  const pinned = list.filter((n) => n.pinned), others = list.filter((n) => !n.pinned);
  const block = (arr) => `<div class="notes ${state.noteView}">${arr.map(noteCardHTML).join('')}</div>`;
  el.innerHTML = (pinned.length && others.length && state.noteFilter === 'all')
    ? `<h2 class="sec-title">Đã ghim</h2>${block(pinned)}<h2 class="sec-title">Khác</h2>${block(others)}`
    : block(list);
}
/** Nút đổi kiểu xem: Ghi chú (lưới ↔ danh sách), Nhắc hẹn (danh sách ↔ lịch tháng) */
function updateViewButton() {
  const b = $('btnView');
  if (state.tab === 'rem') {
    b.innerHTML = icon(state.remView === 'cal' ? 'list' : 'calendar');
    b.setAttribute('aria-label', state.remView === 'cal' ? 'Xem dạng danh sách' : 'Xem lịch tháng');
  } else {
    b.innerHTML = icon(state.noteView === 'grid' ? 'list' : 'grid');
    b.setAttribute('aria-label', state.noteView === 'grid' ? 'Xem dạng danh sách' : 'Xem dạng lưới');
  }
}

/* =========================================================
   8. MÀN NHẮC HẸN
   ========================================================= */
/** occ = true: đây là một lần lặp lại hiển thị trong lịch tháng (không vuốt được) */
function remRowHTML(r, occ = false) {
  const over = !occ && isOverdue(r);
  const hidden = r.private && state.settings.pinEnabled && !state.privateUnlocked;
  return `
  <div class="rem p-${esc(r.priority)} ${over ? 'overdue' : ''} ${r.done ? 'done' : ''}" data-id="${esc(r.id)}" ${occ ? '' : `data-swipe="${esc(r.id)}"`}>
    <button class="check" data-act="done" data-id="${esc(r.id)}" aria-label="${r.done ? 'Bỏ hoàn thành' : 'Hoàn thành'}"><span class="ring">${icon('check')}</span></button>
    <div class="rem-main" data-act="open-rem" data-id="${esc(r.id)}">
      <div class="rem-title">${hidden ? `${icon('lock')} Nhắc hẹn riêng tư` : esc(r.title || '(Không tiêu đề)')}</div>
      <div class="rem-sub">
        <span class="when">${icon('clock')} ${esc(fmtDue(r.due))}</span>
        ${over ? `<span>${esc(fmtLate(r.due))}</span>` : ''}
        <span class="prio-dot">${PRIORITY[r.priority]}</span>
        ${r.repeat !== 'none' ? `<span>${icon('repeat')} ${occ ? 'lần lặp' : REPEAT[r.repeat]}</span>` : ''}
      </div>
      ${r.body && !hidden ? `<p class="rem-body">${esc(r.body)}</p>` : ''}
    </div>
    <div class="rem-acts">
      ${r.done ? `<button class="icon-btn" data-act="trash" data-id="${esc(r.id)}" aria-label="Xoá">${icon('trash')}</button>`
               : `<button class="icon-btn" data-act="focus" data-id="${esc(r.id)}" aria-label="Tập trung ${focus.workMin} phút">${icon('timer')}</button>
                  <button class="icon-btn" data-act="snooze-menu" data-id="${esc(r.id)}" aria-label="Hoãn">${icon('clock')}</button>`}
    </div>
  </div>`;
}

function renderReminders() {
  if (state.remView === 'cal') { renderCalendar(); return; }
  const now = new Date();
  const eod = new Date(); eod.setHours(23, 59, 59, 999);
  const eot = new Date(eod); eot.setDate(eot.getDate() + 1);
  const all = active('reminder').filter(matchQuery);
  const open = all.filter((r) => !r.done);
  const byDue = (a, b) => ((parseLocal(a.due) || Infinity) - (parseLocal(b.due) || Infinity)) || (PRIO_ORDER[a.priority] - PRIO_ORDER[b.priority]);
  const overdue = open.filter(isOverdue).sort(byDue);

  // Dải cảnh báo quá hạn
  $('overdueBanner').innerHTML = overdue.length && state.remFilter !== 'overdue'
    ? `<div class="overdue-banner">${icon('bell')} ${overdue.length} việc đã quá hạn<button data-act="show-overdue">Xem ngay</button></div>` : '';

  const groups = [];
  const f = state.remFilter;
  if (f === 'all') {
    const today = open.filter((r) => { const d = parseLocal(r.due); return d && d >= now && d <= eod; });
    const tmr = open.filter((r) => { const d = parseLocal(r.due); return d && d > eod && d <= eot; });
    const later = open.filter((r) => { const d = parseLocal(r.due); return d && d > eot; });
    const nodate = open.filter((r) => !parseLocal(r.due));
    groups.push(['Quá hạn', overdue, 'danger'], ['Hôm nay', today.sort(byDue)], ['Ngày mai', tmr.sort(byDue)], ['Sắp tới', later.sort(byDue)], ['Chưa đặt giờ', nodate]);
  } else if (f === 'today') {
    groups.push(['Hôm nay', open.filter((r) => { const d = parseLocal(r.due); return d && d >= startOfDay(now) && d <= eod; }).sort(byDue)]);
  } else if (f === 'upcoming') {
    groups.push(['Sắp tới', open.filter((r) => { const d = parseLocal(r.due); return d && d > eod; }).sort(byDue)]);
  } else if (f === 'overdue') {
    groups.push(['Quá hạn', overdue, 'danger']);
  } else if (f === 'done') {
    groups.push(['Đã hoàn thành', all.filter((r) => r.done).sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0))]);
  }
  const html = groups.filter((g) => g[1].length).map(([t, arr, cls]) =>
    `<h2 class="group-title ${cls || ''}">${t} <span class="n">${arr.length}</span></h2><div class="stack">${arr.map(remRowHTML).join('')}</div>`).join('');
  const emptyText = { all: 'Bấm nút + để đặt lịch hẹn đầu tiên.', today: 'Hôm nay không còn việc nào.', upcoming: 'Chưa có lịch cho những ngày tới.', overdue: 'Tuyệt! Không có việc quá hạn.', done: 'Chưa hoàn thành việc nào.' };
  $('remList').innerHTML = html || emptyState('bell', state.query ? 'Không tìm thấy' : 'Trống', state.query ? 'Thử từ khoá khác.' : emptyText[f]);
}

/** Bảng chọn thời gian hoãn */
function openSnoozeMenu(id) {
  const it = find(id); if (!it) return;
  const body = document.createElement('div');
  body.innerHTML = `
    <p class="hint" style="margin:0 0 12px">${esc(it.title)}</p>
    <div class="menu-list">
      <button data-s="${state.settings.snoozeMin}">${icon('clock')} Hoãn ${state.settings.snoozeMin} phút</button>
      <button data-s="60">${icon('clock')} Hoãn 1 giờ</button>
      <button data-s="tomorrow">${icon('clock')} Sáng mai 8:00</button>
      <button data-s="custom">${icon('bell')} Chọn giờ khác…</button>
    </div>`;
  body.addEventListener('click', (e) => {
    const b = e.target.closest('[data-s]'); if (!b) return;
    if (b.dataset.s === 'custom') { openReminderEditor(clone(it)); return; }
    closeSheet();
    snoozeReminder(id, b.dataset.s);
  });
  openSheet('Hoãn nhắc hẹn', body);
}

/* =========================================================
   9. MÀN TIỆN ÍCH: giao diện, thông báo, cài app, sao lưu, lưu trữ, thùng rác
   ========================================================= */
let deferredInstall = null; // sự kiện beforeinstallprompt (Android/Chrome)

function notifStatus() {
  if (NativeApp.ln()) return NativeApp.notifState;
  if (!('Notification' in window)) return { ok: false, text: 'Trình duyệt này không hỗ trợ thông báo hệ thống. App vẫn đổ chuông khi đang mở.' };
  if (Notification.permission === 'granted') return { ok: true, text: '✓ Đã bật thông báo' };
  if (Notification.permission === 'denied') return { ok: false, text: 'Thông báo đang bị chặn. Vào Cài đặt trang web (biểu tượng ổ khoá cạnh địa chỉ) → Thông báo → Cho phép.' };
  return { ok: null, text: 'Chưa bật thông báo hệ thống.' };
}

function renderMore() {
  const el = $('moreBody');
  // Đang gõ trong một ô của trang Cài đặt → không vẽ lại để khỏi mất con trỏ
  const ae = document.activeElement;
  if (ae && el.contains(ae) && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName)) return;
  if (state.moreFilter === 'archive' || state.moreFilter === 'trash') { el.innerHTML = renderBin(state.moreFilter); return; }
  if (state.moreFilter === 'settings') {
    const open = el.querySelector('details.code-box[open]'); // giữ khung mã Apps Script đang mở
    el.innerHTML = renderSettings();
    if (open && el.querySelector('details.code-box')) el.querySelector('details.code-box').open = true;
    fillStorage(); setSyncStatus();
    metaGet('lastBackup').then((t) => { const b = $('backupAge'); if (b) b.textContent = t ? `Lần xuất file gần nhất: ${fmtAgo(t)}` : 'Chưa xuất file sao lưu lần nào.'; }).catch(() => {});
    return;
  }
  const n = notifStatus();
  const count = (t) => active(t).length;
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const fileMode = location.protocol === 'file:';
  el.innerHTML = `
    <div class="panel">
      <div class="stat-row">
        <div><b>${count('quick')}</b><span>Note nhanh</span></div>
        <div><b>${count('note')}</b><span>Ghi chú</span></div>
        <div><b>${active('reminder').filter((r) => !r.done).length}</b><span>Việc chờ</span></div>
        <div><b style="color:var(--danger)">${active('reminder').filter(isOverdue).length}</b><span>Quá hạn</span></div>
      </div>
    </div>

    ${state.backupDue ? `<div class="overdue-banner">${icon('archive')} Đã lâu chưa sao lưu dữ liệu<button data-act="export">Xuất ngay</button></div>` : ''}

    <div class="panel">
      <h3>Thông báo nhắc hẹn</h3>
      <div class="status-line ${n.ok ? 'ok' : n.ok === false ? 'bad' : ''}">${esc(n.text)}</div>
      <div class="row-btns">
        ${n.ok === null ? '<button class="btn" data-act="ask-notif">Bật thông báo</button>' : ''}
        ${n.ok ? '<button class="btn ghost" data-act="test-notif">Gửi thông báo thử</button>' : ''}
        <button class="btn ghost" data-act="test-sound">Thử chuông &amp; rung</button>
      </div>
      <p class="hint">Chuông chắc chắn kêu khi app đang mở hoặc chạy nền gần đây. Trình duyệt có thể tạm dừng app khi tắt hẳn quá lâu, nên với lịch quan trọng hãy dùng bản APK (xem README).${isIOS ? ' Trên iPhone: cần “Thêm vào MH chính” và iOS 16.4+ mới nhận được thông báo.' : ''}</p>
    </div>

    <div class="panel">
      <h3>Cài app lên điện thoại</h3>
      ${standalone ? '<div class="status-line ok">✓ Đang chạy như app đã cài</div>'
        : fileMode ? '<div class="status-line bad">Đang mở trực tiếp từ file. Cần chạy qua địa chỉ http(s) để cài app và chạy offline (xem README).</div>'
        : deferredInstall ? '<button class="btn block" data-act="install">Cài đặt “Sổ Tay”</button>'
        : `<p>${isIOS ? 'Safari: bấm nút Chia sẻ → “Thêm vào MH chính”.' : 'Chrome: menu ⋮ → “Cài đặt ứng dụng” hoặc “Thêm vào màn hình chính”.'}</p>`}
    </div>

    <div class="panel">
      <h3>Sao lưu &amp; khôi phục</h3>
      <p>Xuất toàn bộ dữ liệu ra file .json để cất giữ hoặc chuyển sang máy khác.</p>
      <div class="row-btns">
        <button class="btn" data-act="export">Xuất file .json</button>
        <button class="btn ghost" data-act="import">Nhập từ file .json</button>
      </div>
      <p class="hint" id="backupInfo"></p>
    </div>

    <div class="panel">
      <h3>Dữ liệu</h3>
      <p>${dbFailed ? '⚠ Trình duyệt đang chặn bộ nhớ IndexedDB: dữ liệu sẽ mất khi đóng app. Hãy thoát chế độ ẩn danh.' : 'Toàn bộ dữ liệu nằm trong bộ nhớ của máy này (IndexedDB), không gửi đi đâu.'}</p>
      <div class="row-btns">
        <button class="btn ghost" data-act="load-samples">Thêm lại dữ liệu mẫu</button>
        <button class="btn text-danger" data-act="wipe">Xoá toàn bộ dữ liệu</button>
      </div>
    </div>
    <p class="hint" style="text-align:center">Sổ Tay v1.1 · chạy offline</p>`;
  metaGet('lastBackup').then((t) => { const i = $('backupInfo'); if (i) i.textContent = t ? `Lần xuất gần nhất: ${fmtAgo(t)}` : 'Chưa sao lưu lần nào.'; }).catch(() => {});
}

/** Danh sách Lưu trữ / Thùng rác */
function renderBin(kind) {
  const list = state.items.filter((x) => x.status === (kind === 'archive' ? 'archived' : 'trashed') && matchQuery(x))
    .sort((a, b) => (b.trashedAt || b.updatedAt) - (a.trashedAt || a.updatedAt));
  if (!list.length) return emptyState(kind === 'archive' ? 'archive' : 'trash', kind === 'archive' ? 'Lưu trữ trống' : 'Thùng rác trống',
    kind === 'archive' ? 'Ghi chú đã lưu trữ sẽ nằm ở đây.' : `Mục đã xoá được giữ ${state.settings.trashDays} ngày rồi tự xoá hẳn.`);
  const rows = list.map((it) => {
    const left = it.trashedAt ? Math.max(0, state.settings.trashDays - Math.floor((Date.now() - it.trashedAt) / 864e5)) : null;
    const sub = it.type === 'reminder' ? fmtDue(it.due) : (it.body || it.checklist.map((c) => c.text).join(', '));
    const acts = kind === 'archive'
      ? `<button class="link-btn" data-act="unarchive" data-id="${esc(it.id)}">Bỏ lưu trữ</button><button class="link-btn danger" data-act="trash" data-id="${esc(it.id)}">Xoá</button>`
      : `<button class="link-btn" data-act="restore" data-id="${esc(it.id)}">Khôi phục</button><button class="link-btn danger" data-act="purge" data-id="${esc(it.id)}">Xoá vĩnh viễn</button>`;
    return `<div class="arow">${icon(TYPE_ICON[it.type])}<div><b>${esc(it.title || shortName(it))}</b><p>${esc(TYPE_NAME[it.type])} · ${esc(sub)}${left !== null ? ` · còn ${left} ngày` : ''}</p></div><div class="acts">${acts}</div></div>`;
  }).join('');
  return (kind === 'trash' ? `<div class="row-btns" style="justify-content:flex-end;margin:4px 0 10px"><button class="btn sm danger" data-act="empty-trash">Dọn sạch thùng rác</button></div>` : '')
    + `<div class="stack">${rows}</div>`;
}

/** Xuất dữ liệu ra file JSON */
async function exportData() {
  // Cài đặt đi kèm nhưng KHÔNG chứa mã PIN, token, mã bí mật
  const settings = Object.fromEntries(Object.entries(state.settings).filter(([k]) => !SECRET_KEYS.includes(k) && k !== 'lastSync' && k !== 'lastSyncError'));
  const templates = await getUserTemplates();
  const data = { app: 'sotay', version: 2, exportedAt: new Date().toISOString(), count: state.items.length, items: state.items, settings, templates };
  const json = JSON.stringify(data, null, 2);
  const name = `sotay-backup-${toLocalISO(new Date()).replace(/[:T]/g, '-')}.json`;
  try {
    const blob = new Blob([json], { type: 'application/json' });
    const file = typeof File === 'function' ? new File([blob], name, { type: 'application/json' }) : null;
    // Bản APK: ghi file rồi mở menu chia sẻ của Android (lưu vào Drive, Zalo…)
    if (await nativeShareFile(blob, name, 'Sao lưu Sổ Tay')) { /* đã chia sẻ */ }
    // Trong app đã cài trên điện thoại, mở bảng chia sẻ để lưu vào Drive/Zalo... nếu có thể
    else if (file && navigator.canShare && navigator.canShare({ files: [file] }) && matchMedia('(display-mode: standalone)').matches) {
      await navigator.share({ files: [file], title: 'Sao lưu Sổ Tay' });
    } else {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    }
    await metaSet('lastBackup', Date.now()); state.backupDue = false;
    toast(`Đã xuất ${state.items.length} mục`);
    if (state.tab === 'more') render();
  } catch (e) {
    if (e && e.name === 'AbortError') return; // người dùng tự huỷ bảng chia sẻ
    console.error(e); toast('Không xuất được file. Thử lại trên trình duyệt khác.');
  }
}

/** Nhập dữ liệu từ file JSON: cho chọn Gộp hoặc Thay thế */
async function importFile(file) {
  if (!file) return;
  if (file.size > 20 * 1024 * 1024) { toast('File quá lớn (giới hạn 20 MB)'); return; }
  let data;
  try { data = JSON.parse(await file.text()); } catch (e) { toast('File không đúng định dạng JSON'); return; }
  const raw = Array.isArray(data) ? data : data && Array.isArray(data.items) ? data.items : null;
  if (!raw) { toast('Không tìm thấy dữ liệu Sổ Tay trong file'); return; }
  const items = raw.map(normalizeItem).filter(Boolean);
  if (!items.length) { toast('File không có mục hợp lệ nào'); return; }
  const choice = await ask(`File có ${items.length} mục hợp lệ${raw.length > items.length ? ` (bỏ qua ${raw.length - items.length} mục lỗi)` : ''}.\nBạn muốn làm gì?`, [
    { label: 'Huỷ', value: null, cls: 'ghost' },
    { label: 'Thay thế toàn bộ', value: 'replace', cls: 'danger' },
    { label: 'Gộp vào', value: 'merge' },
  ]);
  if (!choice) return;
  try {
    if (choice === 'replace') {
      await dbClear(); await dbPutMany(items); state.items = items;
      // Khôi phục cả cài đặt & mẫu (giữ nguyên mã PIN, token hiện tại của máy này)
      if (data && data.settings && typeof data.settings === 'object') {
        const keep = Object.fromEntries(SECRET_KEYS.map((k) => [k, state.settings[k]]));
        state.settings = sanitizeSettings(Object.assign({}, DEFAULT_SETTINGS, data.settings, keep));
        state.noteView = state.settings.noteView; await saveSettings(); applySettings();
      }
      if (data && Array.isArray(data.templates)) await metaSet('templates', data.templates.slice(0, 30));
    } else {
      // Gộp: nếu trùng id thì giữ bản sửa mới hơn
      const map = new Map(state.items.map((x) => [x.id, x]));
      const changed = [];
      items.forEach((it) => { const cur = map.get(it.id); if (!cur || it.updatedAt > cur.updatedAt) { map.set(it.id, it); changed.push(it); } });
      await dbPutMany(changed); state.items = [...map.values()];
    }
    resetPad(); render();
    toast(choice === 'replace' ? `Đã khôi phục ${items.length} mục` : 'Đã gộp dữ liệu xong');
  } catch (e) { console.error(e); toast('Lỗi khi ghi dữ liệu nhập'); }
}

/* =========================================================
   10. BOTTOM SHEET & TRÌNH SOẠN THẢO
   ========================================================= */
let sheetOpen = false;
let sheetOnClose = null; // hàm chạy khi đóng sheet (ví dụ tự lưu)

/** Mở bottom sheet. Gắn vào lịch sử trình duyệt để nút Back của Android đóng sheet */
function openSheet(title, bodyEl, { onClose } = {}) {
  if (sheetOpen) { // đang mở sheet khác → chạy hàm đóng cũ rồi thay nội dung, không thêm lịch sử
    const cb = sheetOnClose; sheetOnClose = null; if (cb) cb();
  } else {
    try { history.pushState({ sheet: true }, ''); } catch (e) { /* bỏ qua */ }
  }
  $('sheetTitle').textContent = title;
  const body = $('sheetBody'); body.innerHTML = ''; body.appendChild(bodyEl); body.scrollTop = 0;
  sheetOnClose = onClose || null;
  sheetOpen = true;
  $('sheet').classList.add('open'); $('scrim').classList.add('show');
  document.body.classList.add('no-scroll');
}
/** Đóng sheet. skipCallback = true khi đã tự lưu bằng nút Lưu */
function closeSheet({ fromPop = false, skipCallback = false } = {}) {
  if (!sheetOpen) return;
  sheetOpen = false;
  const cb = sheetOnClose; sheetOnClose = null;
  $('sheet').classList.remove('open'); $('scrim').classList.remove('show');
  document.body.classList.remove('no-scroll');
  if (document.activeElement) document.activeElement.blur();
  if (!fromPop && history.state && history.state.sheet) { try { history.back(); } catch (e) { /* bỏ qua */ } }
  if (cb && !skipCallback) cb();
}

/** Kéo thanh nắm xuống để đóng sheet */
function setupSheetDrag() {
  const sheet = $('sheet'); let y0 = null, dy = 0;
  const start = (e) => { y0 = e.touches[0].clientY; dy = 0; sheet.style.transition = 'none'; };
  const move = (e) => { if (y0 === null) return; dy = Math.max(0, e.touches[0].clientY - y0); sheet.style.transform = `translateY(${dy}px)`; };
  const end = () => { if (y0 === null) return; sheet.style.transition = ''; sheet.style.transform = ''; if (dy > 90) closeSheet(); y0 = null; };
  [$('grab'), document.querySelector('.sheet-head')].forEach((h) => {
    h.addEventListener('touchstart', start, { passive: true });
    h.addEventListener('touchmove', move, { passive: true });
    h.addEventListener('touchend', end);
  });
}

/** Hộp xác nhận tuỳ biến (thay cho confirm() mặc định). Trả về Promise giá trị nút được chọn */
function ask(message, buttons) {
  return new Promise((resolve) => {
    $('dialogMsg').textContent = message;
    const wrap = $('dialogBtns'); wrap.innerHTML = '';
    const done = (v) => { $('dialog').hidden = true; resolve(v); };
    buttons.forEach((b) => {
      const el = document.createElement('button');
      el.className = 'btn ' + (b.cls || ''); el.textContent = b.label;
      el.onclick = () => done(b.value);
      wrap.appendChild(el);
    });
    $('dialog').hidden = false;
    $('dialog').onclick = (e) => { if (e.target === $('dialog')) done(null); };
    wrap.lastChild.focus();
  });
}

/* ---------- Trình soạn Ghi chú ---------- */
/** item = null → ghi chú mới; preset = dữ liệu từ mẫu; converting = đang chuyển từ Note nhanh */
function openNoteEditor(item, { converting = false, preset = null } = {}) {
  const isNew = !item;
  const d = item ? clone(item) : makeItem('note', preset ? clone(preset) : {});
  if (!Array.isArray(d.images)) d.images = [];
  const original = JSON.stringify(item || d);
  const el = document.createElement('div');

  const allTags = () => [...new Set([...PRESET_TAGS, ...active('note').flatMap((n) => n.tags), ...d.tags])];
  const draw = () => {
    el.innerHTML = `
      <div class="title-row">
        <input class="f-title" id="nTitle" placeholder="Tiêu đề" value="${esc(d.title)}" maxlength="500" enterkeyhint="next">
        ${d.private ? `<span class="priv-mark">${icon('lock')} Riêng tư</span>` : ''}
      </div>
      <div class="body-row">
        <textarea class="f-body" id="nBody" placeholder="Nội dung ghi chú… (bấm micro để nói)">${esc(d.body)}</textarea>
        ${micBtn('nMic')}
      </div>

      ${d.images.length ? `<div class="thumbs">${d.images.map((im) => `
        <div class="thumb"><button class="thumb-img" data-img-view="${esc(im.id)}" aria-label="Xem ảnh"><img src="${im.data}" alt="" loading="lazy"></button>
        <button class="thumb-del" data-img-del="${esc(im.id)}" aria-label="Xoá ảnh">${icon('x')}</button></div>`).join('')}</div>` : ''}
      <div class="attach-row">
        <button class="btn ghost sm" id="nCam">${icon('camera')} Chụp ảnh</button>
        <button class="btn ghost sm" id="nGallery">${icon('image')} Thư viện</button>
        <span class="hint" style="margin:0">${d.images.length}/${MAX_IMAGES} ảnh · tự nén</span>
      </div>

      <label class="f-label">Checklist ${d.checklist.length ? `· ${d.checklist.filter((c) => c.done).length}/${d.checklist.length}` : ''}</label>
      <div class="cl-list" id="clList">
        ${d.checklist.map((c) => `
          <div class="cl-row ${c.done ? 'done' : ''}" data-cid="${esc(c.id)}">
            <button class="cl-box" data-cl="toggle" aria-label="Tích chọn"><span>${icon('check')}</span></button>
            <input type="text" value="${esc(c.text)}" data-cl="text" maxlength="1000" aria-label="Nội dung mục">
            <button class="icon-btn sm" data-cl="del" aria-label="Xoá mục">${icon('x')}</button>
          </div>`).join('')}
      </div>
      <div class="cl-add">${icon('plus')}<input type="text" id="clNew" placeholder="Thêm mục checklist (Enter để thêm)" enterkeyhint="enter" maxlength="1000"></div>

      <label class="f-label">Màu thẻ</label>
      <div class="swatches">${COLORS.map((c) => `<button class="swatch c-${c}" data-color="${c}" aria-label="${COLOR_NAMES[c]}" aria-pressed="${d.color === c}"></button>`).join('')}</div>

      <label class="f-label">Tag</label>
      <div class="tag-pick">${allTags().map((t) => `<button class="chip" data-tag="${esc(t)}" aria-selected="${d.tags.includes(t)}">#${esc(t)}</button>`).join('')}</div>
      <div class="tag-new"><input class="f-input" id="tagNew" placeholder="Tag mới…" maxlength="40" enterkeyhint="done"><button class="btn ghost" id="tagAdd">Thêm</button></div>

      <label class="f-label">Thao tác</label>
      <div class="tool-row">
        <button class="chip" data-tool="share">${icon('share')} Chia sẻ</button>
        <button class="chip" data-tool="png">${icon('image')} Xuất ảnh PNG</button>
        <button class="chip" data-tool="md">${icon('note')} Markdown</button>
        ${d.checklist.length ? `<button class="chip" data-tool="focus">${icon('timer')} Tập trung ${focus.workMin || 25}p</button>` : ''}
        <button class="chip" data-tool="template">${icon('plus')} Lưu làm mẫu</button>
      </div>

      <div class="sheet-actions">
        <div class="l">
          <button class="icon-btn ${d.pinned ? 'on' : ''}" id="nPin" aria-label="${d.pinned ? 'Bỏ ghim' : 'Ghim'}" aria-pressed="${d.pinned}">${icon('pin')}</button>
          <button class="icon-btn ${d.private ? 'on' : ''}" id="nPrivate" aria-label="${d.private ? 'Bỏ riêng tư' : 'Đặt riêng tư (khoá PIN)'}" aria-pressed="${!!d.private}">${icon('lock')}</button>
          ${!isNew && !converting ? `<button class="icon-btn" id="nArchive" aria-label="Lưu trữ">${icon('archive')}</button>
          <button class="icon-btn" id="nTrash" aria-label="Xoá">${icon('trash')}</button>` : ''}
        </div>
        <div class="r"><button class="btn" id="nSave">Lưu</button></div>
      </div>`;
    el.querySelectorAll('textarea').forEach((t) => requestAnimationFrame(() => autosize(t)));
  };
  /** Đọc các ô nhập vào bản nháp trước khi vẽ lại */
  const collect = () => {
    const t = el.querySelector('#nTitle'), b = el.querySelector('#nBody');
    if (t) d.title = t.value.trim();
    if (b) d.body = b.value.replace(/\s+$/, '');
    el.querySelectorAll('.cl-row').forEach((row) => {
      const c = d.checklist.find((x) => x.id === row.dataset.cid);
      if (c) c.text = row.querySelector('[data-cl="text"]').value;
    });
  };
  const addChecklist = (src) => {
    const inp = src || el.querySelector('#clNew'); if (!inp) return;
    const v = inp.value.trim(); if (!v) return;
    inp.value = ''; // xoá trước khi vẽ lại, tránh sự kiện blur thêm trùng mục
    collect(); d.checklist.push({ id: uid(), text: v, done: false }); draw();
    el.querySelector('#clNew').focus();
  };
  const addTag = () => {
    const inp = el.querySelector('#tagNew'); const v = inp.value.trim().replace(/^#/, '').slice(0, 40); if (!v) return;
    collect(); if (!d.tags.includes(v)) d.tags.push(v); draw();
  };
  /** Thêm ảnh: nén từng ảnh rồi gắn vào bản nháp */
  const addImages = async (files) => {
    const list = [...files].filter((f) => /^image\//.test(f.type));
    if (!list.length) return;
    const room = MAX_IMAGES - d.images.length;
    if (room <= 0) { toast(`Tối đa ${MAX_IMAGES} ảnh mỗi ghi chú`); return; }
    if (list.length > room) toast(`Chỉ thêm ${room} ảnh đầu (tối đa ${MAX_IMAGES})`);
    collect();
    let saved = 0;
    for (const f of list.slice(0, room)) {
      try { const im = await compressImage(f); d.images.push(im); saved += Math.max(0, f.size - im.size); }
      catch (e) { console.error(e); toast('Không đọc được 1 ảnh'); }
    }
    draw();
    if (saved > 50000) toast(`Đã nén ảnh, tiết kiệm ${fmtBytes(saved)}`);
  };
  const isEmpty = () => !d.title && !d.body.trim() && !d.checklist.some((c) => c.text.trim()) && !d.images.length;
  /** Lưu thật sự: chuyển đổi Note nhanh cũng ghi vào cùng id */
  const commit = () => {
    stopDictation();
    collect();
    d.checklist = d.checklist.filter((c) => c.text.trim());
    if (isEmpty()) { if (!isNew && !converting) toast('Ghi chú trống – chưa lưu thay đổi'); return false; }
    if (JSON.stringify(d) === original && !converting && !preset) return true; // không có thay đổi
    d.type = 'note';
    if (state.padId === d.id) resetPad();
    saveItem(clone(d));
    if (converting) { toast('Đã chuyển thành Ghi chú', 'Mở tab', () => switchTab('notes')); }
    return true;
  };
  const pickFile = (capture) => {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = 'image/*'; inp.multiple = !capture;
    if (capture) inp.setAttribute('capture', 'environment'); // mở thẳng camera sau trên điện thoại
    inp.onchange = () => addImages(inp.files);
    inp.click();
  };

  draw();
  el.addEventListener('click', async (e) => {
    const t = e.target;
    const row = t.closest('.cl-row');
    if (t.closest('[data-cl="toggle"]') && row) { collect(); const c = d.checklist.find((x) => x.id === row.dataset.cid); c.done = !c.done; vibrate(12); draw(); return; }
    if (t.closest('[data-cl="del"]') && row) { collect(); d.checklist = d.checklist.filter((x) => x.id !== row.dataset.cid); vibrate(20); draw(); return; }
    const sw = t.closest('[data-color]'); if (sw) { collect(); d.color = sw.dataset.color; draw(); return; }
    const tg = t.closest('[data-tag]'); if (tg) { collect(); const v = tg.dataset.tag; d.tags = d.tags.includes(v) ? d.tags.filter((x) => x !== v) : [...d.tags, v]; draw(); return; }
    const iv = t.closest('[data-img-view]'); if (iv) { const im = d.images.find((x) => x.id === iv.dataset.imgView); if (im) openLightbox(im.data); return; }
    const idel = t.closest('[data-img-del]'); if (idel) { collect(); d.images = d.images.filter((x) => x.id !== idel.dataset.imgDel); vibrate(20); draw(); return; }
    if (t.closest('#nCam')) { pickFile(true); return; }
    if (t.closest('#nGallery')) { pickFile(false); return; }
    if (t.closest('#nMic')) { toggleDictation(el.querySelector('#nBody'), t.closest('#nMic')); return; }
    if (t.closest('#tagAdd')) { addTag(); return; }
    if (t.closest('#nPin')) { collect(); d.pinned = !d.pinned; draw(); return; }
    if (t.closest('#nPrivate')) {
      collect();
      if (!d.private && !state.settings.pinEnabled) {
        const ok = await ask('Ghi chú riêng tư cần mã PIN để khoá.\nĐặt mã PIN ngay bây giờ?', [{ label: 'Để sau', value: false, cls: 'ghost' }, { label: 'Đặt mã PIN', value: true }]);
        if (!ok || !(await setupPin())) return;
      }
      d.private = !d.private; draw();
      toast(d.private ? 'Ghi chú sẽ bị khoá bằng mã PIN' : 'Đã bỏ chế độ riêng tư'); return;
    }
    const tool = t.closest('[data-tool]');
    if (tool) {
      collect();
      const snap = clone(d); snap.checklist = snap.checklist.filter((c) => c.text.trim());
      const k = tool.dataset.tool;
      if (k === 'share') shareItem(snap);
      else if (k === 'png') exportPNG(snap);
      else if (k === 'md') exportMarkdown(snap);
      else if (k === 'template') saveAsTemplate(snap);
      else if (k === 'focus') { if (commit()) { closeSheet({ skipCallback: true }); startFocus(d.id); } }
      return;
    }
    if (t.closest('#nArchive')) { commit(); closeSheet({ skipCallback: true }); archiveItem(d.id); return; }
    if (t.closest('#nTrash')) { stopDictation(); closeSheet({ skipCallback: true }); trashItem(d.id); return; }
    if (t.closest('#nSave')) { if (commit()) closeSheet({ skipCallback: true }); }
  });
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.id === 'clNew') { e.preventDefault(); addChecklist(); }
    if (e.key === 'Enter' && e.target.id === 'tagNew') { e.preventDefault(); addTag(); }
    if (e.key === 'Enter' && e.target.id === 'nTitle') { e.preventDefault(); el.querySelector('#nBody').focus(); }
    // Enter trong một mục checklist → tạo mục mới ngay bên dưới
    if (e.key === 'Enter' && e.target.dataset.cl === 'text') {
      e.preventDefault(); collect();
      const i = d.checklist.findIndex((x) => x.id === e.target.closest('.cl-row').dataset.cid);
      const nc = { id: uid(), text: '', done: false }; d.checklist.splice(i + 1, 0, nc); draw();
      const inp = el.querySelector(`.cl-row[data-cid="${nc.id}"] input`); if (inp) inp.focus();
    }
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { if (commit()) closeSheet({ skipCallback: true }); }
  });
  el.addEventListener('input', (e) => { if (e.target.tagName === 'TEXTAREA') autosize(e.target); });
  // Gõ dở một mục rồi bấm chỗ khác → vẫn giữ mục đó
  el.addEventListener('blur', (e) => { if (e.target.id === 'clNew' && e.target.isConnected && e.target.value.trim()) addChecklist(e.target); }, true);
  // Dán ảnh từ bộ nhớ tạm (máy tính)
  el.addEventListener('paste', (e) => { const files = [...(e.clipboardData?.files || [])]; if (files.length) { e.preventDefault(); addImages(files); } });

  // Đóng bằng nút X, vuốt xuống, chạm nền mờ hoặc nút Back → tự lưu (như Google Keep)
  openSheet(converting ? 'Chuyển thành Ghi chú' : isNew ? (preset && preset.title ? 'Ghi chú từ mẫu' : 'Ghi chú mới') : 'Sửa ghi chú', el, { onClose: () => commit() });
  if (isNew && !preset) setTimeout(() => el.querySelector('#nTitle').focus(), 280);
}
/** Mở ghi chú: nếu là ghi chú riêng tư thì hỏi mã PIN trước */
async function openNote(id) {
  const n = find(id); if (!n) return;
  if (n.private && !(await unlockPrivate())) return;
  openNoteEditor(n);
}

/* ---------- Trình soạn Nhắc hẹn ---------- */
function openReminderEditor(item, { converting = false, presetDue = null } = {}) {
  const isNew = !item || converting;
  const d = item ? clone(item) : makeItem('reminder', { priority: state.settings.defaultPriority });
  if (!item) {
    if (presetDue) d.due = presetDue;
    else { const t = new Date(); t.setHours(t.getHours() + 1, 0, 0, 0); d.due = toLocalISO(t); }
  }
  const el = document.createElement('div');
  const dueDate = () => (d.due ? d.due.slice(0, 10) : '');
  const dueTime = () => (d.due ? d.due.slice(11, 16) : '');
  const n = notifStatus();

  el.innerHTML = `
    <div class="body-row">
      <input class="f-title" id="rTitle" placeholder="Cần nhắc việc gì?" value="${esc(d.title)}" maxlength="300" enterkeyhint="next">
      ${micBtn('rMic')}
    </div>
    <textarea class="f-body" id="rBody" placeholder="Ghi chú chi tiết (không bắt buộc)">${esc(d.body)}</textarea>

    <label class="f-label">Ngày &amp; giờ hẹn</label>
    <div class="f-row">
      <input class="f-input" type="date" id="rDate" value="${esc(dueDate())}" aria-label="Ngày">
      <input class="f-input" type="time" id="rTime" value="${esc(dueTime())}" aria-label="Giờ">
    </div>
    <div class="quick-times">
      <button class="chip" data-qt="15">+15 phút</button>
      <button class="chip" data-qt="60">+1 giờ</button>
      <button class="chip" data-qt="tonight">Tối nay 20:00</button>
      <button class="chip" data-qt="tomorrow">Sáng mai 8:00</button>
      <button class="chip" data-qt="monday">Thứ 2 tới 8:00</button>
    </div>

    <label class="f-label">Mức độ ưu tiên</label>
    <div class="seg prio" id="rPrio">${Object.entries(PRIORITY).map(([k, v]) => `<button data-v="${k}" aria-pressed="${d.priority === k}">${v}</button>`).join('')}</div>

    <label class="f-label">Lặp lại</label>
    <div class="seg" id="rRepeat">${Object.entries(REPEAT).map(([k, v]) => `<button data-v="${k}" aria-pressed="${d.repeat === k}">${v.replace('Hằng ', '')}</button>`).join('')}</div>

    <div class="f-error" id="rErr" hidden></div>
    ${n.ok === null ? `<p class="hint">🔔 Thông báo hệ thống chưa bật. <button class="link-btn" data-act="ask-notif" style="padding:0;min-height:32px;text-decoration:underline">Bật ngay</button></p>` : ''}
    ${!isNew ? `<label class="f-label">Thao tác</label>
    <div class="tool-row">
      <button class="chip" data-rtool="share">${icon('share')} Chia sẻ</button>
      ${!d.done ? `<button class="chip" data-rtool="focus">${icon('timer')} Tập trung ${focus.workMin || 25}p</button>` : ''}
      <button class="chip" data-rtool="md">${icon('note')} Markdown</button>
    </div>` : ''}

    <div class="sheet-actions">
      <div class="l">${!isNew ? `<button class="icon-btn" id="rTrash" aria-label="Xoá">${icon('trash')}</button>` : ''}
        ${!isNew && !d.done ? `<button class="btn ghost sm" id="rDone">${icon('check')} Hoàn thành</button>` : ''}</div>
      <div class="r"><button class="btn ghost" id="rCancel">Huỷ</button><button class="btn" id="rSave">Lưu</button></div>
    </div>`;

  const setDue = (date) => { el.querySelector('#rDate').value = toLocalISO(date).slice(0, 10); el.querySelector('#rTime').value = toLocalISO(date).slice(11, 16); hideErr(); };
  const showErr = (m) => { const e = el.querySelector('#rErr'); e.textContent = m; e.hidden = false; vibrate(60); };
  const hideErr = () => { el.querySelector('#rErr').hidden = true; };
  const segPick = (wrapId, key) => (e) => {
    const b = e.target.closest('button[data-v]'); if (!b) return;
    d[key] = b.dataset.v;
    el.querySelectorAll(`#${wrapId} button`).forEach((x) => x.setAttribute('aria-pressed', x === b));
  };
  el.querySelector('#rPrio').addEventListener('click', segPick('rPrio', 'priority'));
  el.addEventListener('click', (e) => {
    if (e.target.closest('#rMic')) { toggleDictation(el.querySelector('#rTitle'), e.target.closest('#rMic')); return; }
    const tb = e.target.closest('[data-rtool]'); if (!tb) return;
    const cur = Object.assign(clone(d), { title: el.querySelector('#rTitle').value.trim() || d.title, body: el.querySelector('#rBody').value.trim() });
    if (tb.dataset.rtool === 'share') shareItem(cur);
    else if (tb.dataset.rtool === 'md') exportMarkdown(cur);
    else if (tb.dataset.rtool === 'focus') { closeSheet(); startFocus(d.id); }
  });
  el.querySelector('#rRepeat').addEventListener('click', segPick('rRepeat', 'repeat'));
  el.querySelector('#rBody').addEventListener('input', (e) => autosize(e.target));
  requestAnimationFrame(() => autosize(el.querySelector('#rBody')));

  el.addEventListener('click', (e) => {
    const q = e.target.closest('[data-qt]');
    if (q) {
      const now = new Date(); let t;
      if (q.dataset.qt === '15') t = new Date(Date.now() + 15 * 6e4);
      else if (q.dataset.qt === '60') t = new Date(Date.now() + 60 * 6e4);
      else if (q.dataset.qt === 'tonight') { t = new Date(now); t.setHours(20, 0, 0, 0); if (t <= now) t.setDate(t.getDate() + 1); }
      else if (q.dataset.qt === 'tomorrow') { t = new Date(now); t.setDate(t.getDate() + 1); t.setHours(8, 0, 0, 0); }
      else { t = new Date(now); t.setDate(t.getDate() + (((8 - t.getDay()) % 7) || 7)); t.setHours(8, 0, 0, 0); }
      setDue(t); return;
    }
    if (e.target.closest('#rCancel')) { closeSheet(); return; }
    if (e.target.closest('#rTrash')) { closeSheet({ skipCallback: true }); trashItem(d.id); return; }
    if (e.target.closest('#rDone')) { closeSheet({ skipCallback: true }); completeReminder(d.id); return; }
    if (e.target.closest('#rSave')) save();
  });
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.id === 'rTitle') { e.preventDefault(); el.querySelector('#rDate').focus(); }
  });
  el.addEventListener('input', (e) => { if (e.target.id === 'rDate' || e.target.id === 'rTime') hideErr(); });

  /** Kiểm tra dữ liệu và lưu */
  function save() {
    const title = el.querySelector('#rTitle').value.trim();
    const date = el.querySelector('#rDate').value;
    const time = el.querySelector('#rTime').value;
    if (!title) { showErr('Hãy nhập nội dung cần nhắc.'); el.querySelector('#rTitle').focus(); return; }
    if (!date && !time) { showErr('Hãy chọn ngày và giờ hẹn (hoặc bấm một mốc nhanh bên trên).'); return; }
    if (!date) { showErr('Thiếu ngày hẹn.'); el.querySelector('#rDate').focus(); return; }
    const due = `${date}T${time || '08:00'}`;
    if (!parseLocal(due)) { showErr('Ngày giờ không hợp lệ.'); return; }
    let finalDue = due;
    if (parseLocal(due) <= new Date()) {
      if (d.repeat !== 'none') finalDue = nextOccurrence(due, d.repeat); // lặp lại → tự nhảy sang lần kế tiếp
      else { showErr('Thời điểm này đã qua. Hãy chọn giờ trong tương lai.'); return; }
    }
    if (finalDue !== d.due) d.notifiedFor = null;
    d.title = title; d.body = el.querySelector('#rBody').value.trim(); d.due = finalDue;
    d.type = 'reminder'; d.done = false; d.doneAt = null;
    if (state.padId === d.id) resetPad();
    saveItem(d);
    closeSheet({ skipCallback: true });
    vibrate(15);
    toast(`${converting ? 'Đã chuyển thành nhắc hẹn' : 'Đã đặt lịch'}: ${fmtDue(d.due)}${!time ? ' (mặc định 08:00)' : ''}`, converting ? 'Mở tab' : null, converting ? () => switchTab('rem') : null);
    if (notifStatus().ok === null) setTimeout(() => toast('Bật thông báo để được báo cả khi đang dùng app khác', 'Bật', requestNotif), 2600);
  }

  openSheet(converting ? 'Chuyển thành Nhắc hẹn' : isNew ? 'Nhắc hẹn mới' : 'Sửa nhắc hẹn', el);
  if (!item) setTimeout(() => el.querySelector('#rTitle').focus(), 280);
}

/* ---------- Toast ---------- */
let toastTimer;
function toast(msg, actLabel, actFn) {
  $('toastMsg').textContent = msg;
  const b = $('toastAct');
  if (actLabel && actFn) { b.hidden = false; b.textContent = actLabel; b.onclick = () => { $('toast').classList.remove('show'); actFn(); }; }
  else { b.hidden = true; b.onclick = null; }
  $('toast').classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('show'), actLabel ? 5500 : 2800);
}

/* =========================================================
   11. BỘ MÁY NHẮC HẸN: kiểm tra giờ, chuông, rung, thông báo, Không làm phiền
   ========================================================= */
let audioCtx = null;
const alarmQueue = [];
let alarmShowing = null;

/** Trình duyệt chỉ cho phát âm thanh sau khi người dùng chạm vào trang → "mở khoá" ở lần chạm đầu */
function unlockAudio() {
  try {
    if (!audioCtx) { const AC = window.AudioContext || window.webkitAudioContext; if (AC) audioCtx = new AC(); }
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
  } catch (e) { /* bỏ qua */ }
}
/** Phát một nốt nhạc tổng hợp bằng Web Audio API (không cần file âm thanh) */
function tone(t, freq, dur, type, peak) {
  const o = audioCtx.createOscillator(), g = audioCtx.createGain();
  o.type = type; o.frequency.value = freq;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + 0.015);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(audioCtx.destination);
  o.start(t); o.stop(t + dur + 0.05);
}
/**
 * Phát âm báo theo cài đặt. kind: 'chime' | 'bell' | 'beep' (mặc định theo Cài đặt)
 * force = true: bỏ qua giờ Không làm phiền (dùng cho nút Nghe thử, Pomodoro)
 */
function playChime(force = false, kind) {
  const s = state.settings;
  kind = kind || s.sound;
  if (kind === 'off') return;
  if (!force && inQuietHours()) return;
  try {
    unlockAudio(); if (!audioCtx) return;
    const v = Math.max(0.001, s.volume) * 0.5;
    const t0 = audioCtx.currentTime + 0.05;
    if (kind === 'chime') {          // 3 nốt đi lên, lặp 2 lần
      for (let r = 0; r < 2; r++) [880, 1175, 1568].forEach((f, i) => tone(t0 + r * 0.9 + i * 0.18, f, 0.5, 'sine', v));
    } else if (kind === 'bell') {    // chuông ngân dài kèm hoà âm
      for (let r = 0; r < 3; r++) { const t = t0 + r * 1.1; tone(t, 660, 1.6, 'sine', v); tone(t, 1320, 1.0, 'sine', v * 0.35); tone(t, 1980, 0.6, 'triangle', v * 0.15); }
    } else if (kind === 'beep') {    // bíp dồn dập kiểu đồng hồ báo thức
      for (let r = 0; r < 3; r++) for (let i = 0; i < 4; i++) tone(t0 + r * 0.9 + i * 0.13, 1000, 0.08, 'square', v * 0.45);
    }
  } catch (e) { console.warn('Không phát được âm thanh', e); }
}

/** Xin quyền thông báo (phải gọi từ thao tác bấm của người dùng) */
async function requestNotif() {
  if (NativeApp.ln()) { await nativeRequestPermission(true); if (state.tab === 'more') render(); return; }
  if (!('Notification' in window)) { toast('Trình duyệt không hỗ trợ thông báo'); return; }
  try {
    const p = await Notification.requestPermission();
    if (p === 'granted') toast('Đã bật thông báo ✓');
    else if (p === 'denied') toast('Bạn đã chặn thông báo. Có thể bật lại trong cài đặt trang web.');
    else toast('Chưa cấp quyền thông báo');
  } catch (e) { toast('Không xin được quyền thông báo'); }
  if (state.tab === 'more') render();
}

/** Bắn thông báo hệ thống qua Service Worker (có nút Hoàn thành / Hoãn) */
async function systemNotify(it, isTest = false) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return false;
  const quiet = !isTest && inQuietHours();
  const sn = state.settings.snoozeMin;
  const hidePrivate = it && it.private && state.settings.pinEnabled;
  const title = isTest ? 'Sổ Tay: thông báo thử' : `⏰ ${hidePrivate ? 'Nhắc hẹn riêng tư' : (it.title || 'Nhắc hẹn')}`;
  const opts = {
    body: isTest ? 'Thông báo đang hoạt động tốt.' : [fmtDue(it.due), hidePrivate ? '' : it.body].filter(Boolean).join(' · '),
    tag: isTest ? 'sotay-test' : 'rem-' + it.id,
    renotify: true, requireInteraction: !isTest, silent: quiet,
    icon: 'icons/icon-192.png', badge: 'icons/badge-96.png',
    vibrate: quiet || !state.settings.vibrate ? [] : [200, 100, 200, 100, 400],
    data: { id: it ? it.id : null },
    actions: isTest ? [] : [{ action: 'done', title: '✓ Hoàn thành' }, { action: 'snooze', title: `⏰ Hoãn ${sn} phút` }],
  };
  try {
    const reg = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : null;
    if (reg && reg.showNotification) { await reg.showNotification(title, opts); return true; }
    const { actions, ...plain } = opts; // Notification() thường không hỗ trợ actions
    new Notification(title, plain); return true;
  } catch (e) { console.warn('Không hiện được thông báo', e); return false; }
}

/** Kiểm tra định kỳ: việc nào đến giờ mà chưa báo → báo */
function checkDue() {
  const now = Date.now();
  const toSave = [];
  for (const it of state.items) {
    if (it.type !== 'reminder' || it.status !== 'active' || it.done || !it.due) continue;
    const d = parseLocal(it.due); if (!d) continue;
    if (d.getTime() <= now && it.notifiedFor !== it.due) {
      // Chỉ đổ chuông cho việc trễ dưới 12 giờ; việc cũ hơn chỉ hiện trong mục Quá hạn
      if (now - d.getTime() < 12 * 3600e3) fireAlarm(it);
      it.notifiedFor = it.due;
      toSave.push(it);
    }
  }
  if (toSave.length) dbPutMany(toSave).catch(console.error);
  render(); // cập nhật nhãn "quá hạn", huy hiệu
}

function fireAlarm(it) {
  if (alarmShowing === it.id || alarmQueue.includes(it.id)) return;
  alarmQueue.push(it.id);
  if (!alarmShowing) showNextAlarm();
  // Khi app đang ở nền (người dùng mở app khác) → thông báo hệ thống
  if (document.visibilityState !== 'visible') systemNotify(it);
}
function showNextAlarm() {
  const id = alarmQueue.shift();
  const it = id && find(id);
  if (!it) { alarmShowing = null; $('alarm').hidden = true; return; }
  alarmShowing = id;
  const quiet = inQuietHours();
  const hidePrivate = it.private && state.settings.pinEnabled && !state.privateUnlocked;
  $('alarmWhen').textContent = `${fmtDue(it.due)} · Ưu tiên ${PRIORITY[it.priority]}${quiet ? ' · 🌙 Không làm phiền' : ''}`;
  $('alarmTitle').textContent = hidePrivate ? 'Nhắc hẹn riêng tư' : (it.title || 'Nhắc hẹn');
  $('alarmBody').textContent = hidePrivate ? '' : (it.body || '');
  $('alarmBody').hidden = hidePrivate || !it.body;
  const sb = $('alarm').querySelector('[data-alarm="snooze"]');
  sb.textContent = `+${state.settings.snoozeMin} phút`;
  $('alarm').hidden = false;
  if (!quiet) { playChime(); vibrate([300, 120, 300, 120, 600]); }
  document.title = '⏰ ' + (hidePrivate ? 'Nhắc hẹn' : (it.title || 'Nhắc hẹn'));
}
function handleAlarmButton(action) {
  const id = alarmShowing;
  $('alarm').hidden = true; alarmShowing = null; document.title = 'Sổ Tay – Ghi chú & Nhắc hẹn';
  if (id) {
    if (action === 'done') completeReminder(id);
    else if (action === 'snooze') snoozeReminder(id, String(state.settings.snoozeMin));
    else if (['60', 'tomorrow'].includes(action)) snoozeReminder(id, action);
    else if (action === 'focus') startFocus(id);
    closeSystemNotification(id);
  }
  setTimeout(showNextAlarm, 250);
}
async function closeSystemNotification(id) {
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    const list = reg ? await reg.getNotifications({ tag: 'rem-' + id }) : [];
    list.forEach((n) => n.close());
  } catch (e) { /* bỏ qua */ }
}
/** Xử lý nút bấm trên thông báo hệ thống (do Service Worker chuyển về) */
function handleNotifAction(action, id) {
  const it = id && find(id);
  if (!it) return;
  if (alarmShowing === id) { $('alarm').hidden = true; alarmShowing = null; setTimeout(showNextAlarm, 250); }
  if (action === 'done') completeReminder(id);
  else if (action === 'snooze' || action === 'snooze15') snoozeReminder(id, String(state.settings.snoozeMin));
  else { switchTab('rem'); openReminderEditor(it); }
}


/* =========================================================
   11b. CÀI ĐẶT NÂNG CAO: tài khoản, giao diện, font, chuông, Không làm phiền, PIN, hệ thống
   Toàn bộ cài đặt lưu trong IndexedDB (kho "meta", khoá "settings") và áp dụng tức thì.
   ========================================================= */
const ACCENTS = {
  amber: { name: 'Vàng nắng', hex: '#f5b301' }, blue: { name: 'Xanh dương', hex: '#2f6bff' },
  teal: { name: 'Xanh ngọc', hex: '#0f9d9a' }, green: { name: 'Xanh lá', hex: '#1f9d55' },
  coral: { name: 'San hô', hex: '#ff6b4a' }, pink: { name: 'Hồng', hex: '#e0457f' },
  violet: { name: 'Tím', hex: '#7357f6' }, graphite: { name: 'Than chì', hex: '#2b2d33' },
};
const FONTS = {
  system: { name: 'Mặc định của máy', css: 'system-ui, sans-serif', gf: null },
  bevietnam: { name: 'Be Vietnam Pro', css: "'Be Vietnam Pro', sans-serif", gf: 'Be+Vietnam+Pro:wght@400;500;700;800' },
  inter: { name: 'Inter', css: "'Inter', sans-serif", gf: 'Inter:wght@400;500;700;800' },
  nunito: { name: 'Nunito – tròn, thân thiện', css: "'Nunito', sans-serif", gf: 'Nunito:wght@400;600;700;800' },
  lora: { name: 'Lora – có chân, kiểu sách', css: "'Lora', serif", gf: 'Lora:wght@400;500;600;700' },
  mono: { name: 'JetBrains Mono – kiểu code', css: "'JetBrains Mono', monospace", gf: 'JetBrains+Mono:wght@400;500;700;800' },
};
const SOUNDS = { chime: 'Chuông 3 nốt', bell: 'Chuông ngân', beep: 'Bíp dồn dập', off: 'Tắt âm' };
const DEFAULT_SETTINGS = {
  // Tài khoản
  name: '', email: '', avatarColor: 'amber',
  avatarType: 'initial', avatarPreset: 'cat', avatarPhoto: '', // ảnh hồ sơ: chữ cái | ảnh mẫu | ảnh riêng
  // Khởi động & hiển thị
  startTab: 'last', theme: 'auto', accent: 'amber', font: 'system', fontScale: 1, density: 'comfortable',
  noteView: 'grid', timeFormat: '24h', vibrate: true,
  // Thông báo & chuông
  sound: 'chime', volume: 0.7, snoozeMin: 15, defaultPriority: 'med',
  quietEnabled: false, quietStart: '22:00', quietEnd: '06:30',
  // Bảo mật
  pinEnabled: false, pinHash: null, pinSalt: null, lockAfter: 1,
  // Hệ thống
  trashDays: 30, backupRemind: 7, weekStart: 'mon',
  // Đồng bộ đám mây
  syncMethod: 'off', gistToken: '', gistId: '', gasUrl: '', gasKey: '', autoSync: false, lastSync: 0, lastSyncError: '',
};
/** Thông tin bí mật: không bao giờ đưa vào file sao lưu .json */
const SECRET_KEYS = ['pinHash', 'pinSalt', 'pinEnabled', 'gistToken', 'gasKey'];

/** Đọc cài đặt: IndexedDB là bản gốc */
async function loadSettings() {
  let saved = null;
  try { saved = await metaGet('settings'); } catch (e) { /* dùng mặc định */ }
  if (!saved) { // lần đầu: tạo từ bản sao giao diện (nếu có)
    try { saved = JSON.parse(localStorage.getItem('sotay-ui') || 'null'); } catch (e) { saved = null; }
    if (saved) saved.pinEnabled = false; // không có hash thì không thể khoá
  }
  state.settings = sanitizeSettings(Object.assign({}, DEFAULT_SETTINGS, saved || {}));
  state.noteView = state.settings.noteView;
}
/** Giữ cài đặt trong giới hạn hợp lệ (phòng file sao lưu bị sửa tay) */
function sanitizeSettings(s) {
  const pick = (v, allowed, d) => (allowed.includes(v) ? v : d);
  const D = DEFAULT_SETTINGS;
  s.name = String(s.name || '').slice(0, 60); s.email = String(s.email || '').slice(0, 80);
  s.avatarColor = pick(s.avatarColor, Object.keys(ACCENTS), D.avatarColor);
  s.avatarPreset = pick(s.avatarPreset, Object.keys(AVATARS), D.avatarPreset);
  s.avatarPhoto = typeof s.avatarPhoto === 'string' && /^data:image\/jpeg;base64,/.test(s.avatarPhoto) && s.avatarPhoto.length < 400000 ? s.avatarPhoto : '';
  s.avatarType = pick(s.avatarType, ['initial', 'preset', 'photo'], D.avatarType);
  if (s.avatarType === 'photo' && !s.avatarPhoto) s.avatarType = 'initial';
  s.startTab = pick(s.startTab, ['last', 'quick', 'notes', 'rem'], D.startTab);
  s.theme = pick(s.theme, ['auto', 'light', 'dark'], D.theme);
  s.accent = pick(s.accent, Object.keys(ACCENTS), D.accent);
  s.font = pick(s.font, Object.keys(FONTS), D.font);
  s.fontScale = pick(Number(s.fontScale), [0.9, 1, 1.12, 1.25], D.fontScale);
  s.density = pick(s.density, ['comfortable', 'compact'], D.density);
  s.noteView = pick(s.noteView, ['grid', 'list'], D.noteView);
  s.timeFormat = pick(s.timeFormat, ['24h', '12h'], D.timeFormat);
  s.vibrate = s.vibrate !== false;
  s.sound = pick(s.sound, Object.keys(SOUNDS), D.sound);
  s.volume = Math.min(1, Math.max(0, Number(s.volume) || 0));
  s.snoozeMin = pick(Number(s.snoozeMin), [5, 10, 15, 30], D.snoozeMin);
  s.defaultPriority = pick(s.defaultPriority, Object.keys(PRIORITY), D.defaultPriority);
  s.quietEnabled = !!s.quietEnabled;
  s.quietStart = /^\d{2}:\d{2}$/.test(s.quietStart) ? s.quietStart : D.quietStart;
  s.quietEnd = /^\d{2}:\d{2}$/.test(s.quietEnd) ? s.quietEnd : D.quietEnd;
  s.lockAfter = pick(Number(s.lockAfter), [0, 1, 5, 15], D.lockAfter);
  s.trashDays = pick(Number(s.trashDays), [7, 15, 30], D.trashDays);
  s.backupRemind = pick(Number(s.backupRemind), [0, 7, 15, 30], D.backupRemind);
  s.weekStart = pick(s.weekStart, ['mon', 'sun'], D.weekStart);
  s.syncMethod = pick(s.syncMethod, ['off', 'gist', 'gas'], D.syncMethod);
  ['gistToken', 'gistId', 'gasUrl', 'gasKey', 'lastSyncError'].forEach((k) => { s[k] = String(s[k] || '').trim().slice(0, 400); });
  s.autoSync = !!s.autoSync; s.lastSync = Number(s.lastSync) || 0;
  s.pinEnabled = !!(s.pinEnabled && s.pinHash && s.pinSalt);
  return s;
}
/** Lưu cài đặt vào IndexedDB + bản sao giao diện (không chứa mã PIN) để đọc nhanh lúc mở app */
async function saveSettings() {
  const s = state.settings;
  try {
    localStorage.setItem('sotay-ui', JSON.stringify({ theme: s.theme, accent: s.accent, density: s.density, font: s.font, fontScale: s.fontScale, pinEnabled: s.pinEnabled }));
  } catch (e) { /* bỏ qua */ }
  try { await metaSet('settings', s); } catch (e) { console.error(e); toast('Không lưu được cài đặt'); }
}
/** Đổi một cài đặt → lưu → áp dụng ngay */
function setSetting(key, value, { rerender = true } = {}) {
  state.settings[key] = value;
  sanitizeSettings(state.settings);
  if (key === 'noteView') { state.noteView = state.settings.noteView; updateViewButton(); }
  saveSettings();
  applySettings();
  if (rerender) render();
}

/** Áp dụng toàn bộ cài đặt giao diện lên trang */
function applySettings() {
  const s = state.settings, r = document.documentElement;
  const dark = s.theme === 'dark' || (s.theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  r.setAttribute('data-theme', dark ? 'dark' : 'light');
  r.setAttribute('data-accent', s.accent);
  r.setAttribute('data-density', s.density);
  r.setAttribute('data-font', s.font);
  r.style.setProperty('--scale', s.fontScale);
  loadFont(s.font);
  document.querySelector('meta[name="theme-color"]').setAttribute('content', dark ? '#111215' : ACCENTS[s.accent].hex);
  $('btnTheme').innerHTML = icon({ auto: 'auto', light: 'sun', dark: 'moon' }[s.theme]);
  $('btnTheme').setAttribute('aria-label', `Giao diện: ${{ auto: 'tự động', light: 'sáng', dark: 'tối' }[s.theme]}`);
  $('btnAccount').innerHTML = avatarHTML(34);
  updateGreeting();
}
/** Tải font Google khi cần (Service Worker sẽ lưu lại để dùng offline) */
function loadFont(key) {
  const f = FONTS[key], link = $('fontLink');
  const href = f && f.gf ? `https://fonts.googleapis.com/css2?family=${f.gf}&display=swap` : '';
  if (href && link.getAttribute('href') !== href) link.setAttribute('href', href);
  if (!href) link.removeAttribute('href');
}
let fontPreviewLoaded = false;
function loadFontPreviews() { // để mỗi lựa chọn font hiện đúng dáng chữ của nó
  if (fontPreviewLoaded || !navigator.onLine) return;
  fontPreviewLoaded = true;
  const l = document.createElement('link'); l.rel = 'stylesheet';
  l.href = 'https://fonts.googleapis.com/css2?' + Object.values(FONTS).filter((f) => f.gf).map((f) => 'family=' + f.gf).join('&') + '&display=swap';
  document.head.appendChild(l);
}

/** Giờ theo định dạng 24h hoặc 12h (SA/CH) */
function fmtClock(d) {
  if (state.settings && state.settings.timeFormat === '12h') {
    const h = d.getHours() % 12 || 12;
    return `${h}:${pad2(d.getMinutes())} ${d.getHours() < 12 ? 'SA' : 'CH'}`;
  }
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** Chữ cái ảnh đại diện: chữ đầu của tên gọi (từ cuối của họ tên Việt) */
function initials(name) {
  const w = String(name || '').trim().split(/\s+/).filter(Boolean);
  return w.length ? w[w.length - 1][0].toUpperCase() : '';
}
/** Ảnh hồ sơ: ảnh riêng → ảnh mẫu → chữ cái đầu của tên */
function avatarHTML(size) {
  const s = state.settings;
  if (s.avatarType === 'photo' && s.avatarPhoto) return `<span class="avatar pic" style="--s:${size}px"><img src="${s.avatarPhoto}" alt="Ảnh hồ sơ"></span>`;
  if (s.avatarType === 'preset' && AVATARS[s.avatarPreset]) return `<span class="avatar pic" style="--s:${size}px">${avatarSVG(s.avatarPreset)}</span>`;
  const ini = initials(s.name);
  return `<span class="avatar" style="--s:${size}px;--a:${ACCENTS[s.avatarColor].hex}">${ini ? esc(ini) : icon('user')}</span>`;
}

/* ---------- 10 ảnh hồ sơ mẫu (vẽ bằng SVG, không cần tải mạng) ---------- */
const AV_EYES = (y, l = 25, r = 39, rr = 2.6) => `<circle cx="${l}" cy="${y}" r="${rr}" fill="#1f2937"/><circle cx="${r}" cy="${y}" r="${rr}" fill="#1f2937"/><circle cx="${l + 0.9}" cy="${y - 0.9}" r="${rr * 0.35}" fill="#fff"/><circle cx="${r + 0.9}" cy="${y - 0.9}" r="${rr * 0.35}" fill="#fff"/>`;
const AVATARS = {
  cat: { name: 'Mèo cam', bg: '#ffe1b3', art: `<path d="M13 28 17 9l12 11z M51 28 47 9 35 20z" fill="#f59e42"/><path d="M18 22l1.6-8 5.6 5z M46 22l-1.6-8-5.6 5z" fill="#ffc9a8"/><ellipse cx="32" cy="37" rx="20" ry="17" fill="#f59e42"/><path d="M27 23q5-3 10 0" stroke="#d97706" stroke-width="2.4" fill="none" stroke-linecap="round"/>${AV_EYES(35)}<path d="M30 40.5h4l-2 2.6z" fill="#e8505b"/><path d="M29 45q3 2.6 6 0 M13 40h9 M14 45l8-2 M51 40h-9 M50 45l-8-2" stroke="#7c4a1e" stroke-width="1.4" fill="none" stroke-linecap="round"/>` },
  dog: { name: 'Cún nâu', bg: '#dbeafe', art: `<ellipse cx="32" cy="35" rx="17" ry="18" fill="#c58b52"/><ellipse cx="15" cy="33" rx="6" ry="13" fill="#8a5a2b" transform="rotate(14 15 33)"/><ellipse cx="49" cy="33" rx="6" ry="13" fill="#8a5a2b" transform="rotate(-14 49 33)"/><ellipse cx="32" cy="43" rx="10" ry="8" fill="#f3d9bf"/>${AV_EYES(32, 25, 39)}<ellipse cx="32" cy="39.5" rx="3.8" ry="2.8" fill="#1f2937"/><path d="M29.5 46q2.5 5 5 0z" fill="#f472b6"/><path d="M28 45q4 2.6 8 0" stroke="#7c4a1e" stroke-width="1.4" fill="none" stroke-linecap="round"/>` },
  fox: { name: 'Cáo đỏ', bg: '#d1fae5', art: `<path d="M11 24 17 6l11 13z M53 24 47 6 36 19z" fill="#f97316"/><path d="M16 18l2-7 5 5z M48 18l-2-7-5 5z" fill="#7c2d12"/><path d="M9 25q23-15 46 0L32 55z" fill="#f97316"/><path d="M9 25l23 30-9-23z M55 25 32 55l9-23z" fill="#fff7ed"/>${AV_EYES(33, 24, 40)}<circle cx="32" cy="50" r="2.8" fill="#1f2937"/>` },
  owl: { name: 'Cú mèo', bg: '#ede9fe', art: `<path d="M15 23l2-11 8 7z M49 23l-2-11-8 7z" fill="#6b4423"/><ellipse cx="32" cy="38" rx="18" ry="20" fill="#8b5e3c"/><ellipse cx="32" cy="47" rx="10.5" ry="10" fill="#d6b48a"/><path d="M27 45q2 2 4 0 M33 45q2 2 4 0 M30 50q2 2 4 0" stroke="#a47a4f" stroke-width="1.3" fill="none"/><circle cx="25" cy="32" r="7.5" fill="#fff"/><circle cx="39" cy="32" r="7.5" fill="#fff"/>${AV_EYES(32, 25, 39, 3.4)}<path d="M29.5 37h5L32 41.5z" fill="#f59e0b"/>` },
  bear: { name: 'Gấu nâu', bg: '#fde68a', art: `<circle cx="17" cy="20" r="7.5" fill="#92400e"/><circle cx="47" cy="20" r="7.5" fill="#92400e"/><circle cx="17" cy="20" r="3.8" fill="#d97706"/><circle cx="47" cy="20" r="3.8" fill="#d97706"/><circle cx="32" cy="36" r="19" fill="#92400e"/><ellipse cx="32" cy="43" rx="9.5" ry="7.5" fill="#e7b98a"/>${AV_EYES(33)}<ellipse cx="32" cy="40" rx="3.6" ry="2.6" fill="#1f2937"/><path d="M29 45q3 2.6 6 0" stroke="#5b2a0a" stroke-width="1.4" fill="none" stroke-linecap="round"/>` },
  rabbit: { name: 'Thỏ trắng', bg: '#fce7f3', art: `<ellipse cx="24" cy="16" rx="5.5" ry="14" fill="#fff"/><ellipse cx="40" cy="16" rx="5.5" ry="14" fill="#fff"/><ellipse cx="24" cy="17" rx="2.6" ry="10" fill="#f9a8d4"/><ellipse cx="40" cy="17" rx="2.6" ry="10" fill="#f9a8d4"/><ellipse cx="32" cy="40" rx="17" ry="16" fill="#fff"/>${AV_EYES(38, 26, 38, 2.4)}<circle cx="21" cy="44" r="3.2" fill="#fbcfe8"/><circle cx="43" cy="44" r="3.2" fill="#fbcfe8"/><path d="M30.2 43h3.6L32 45.4z" fill="#f472b6"/><path d="M29 47q1.5 1.6 3 0q1.5 1.6 3 0" stroke="#9d174d" stroke-width="1.2" fill="none"/>` },
  penguin: { name: 'Cánh cụt', bg: '#e0f2fe', art: `<ellipse cx="32" cy="38" rx="19" ry="21" fill="#1f2937"/><ellipse cx="32" cy="41" rx="12.5" ry="15" fill="#fff"/>${AV_EYES(34, 27, 37, 2.3)}<path d="M28.5 39h7L32 44z" fill="#f59e0b"/><circle cx="23.5" cy="42" r="2.6" fill="#fda4af"/><circle cx="40.5" cy="42" r="2.6" fill="#fda4af"/>` },
  dino: { name: 'Khủng long', bg: '#fef3c7', art: `<path d="M17 18l4-9 5 8z M26 14l5-9 4 8z M36 15l5-8 3 9z" fill="#16a34a"/><ellipse cx="32" cy="37" rx="20" ry="18" fill="#4ade80"/><circle cx="19" cy="42" r="2.4" fill="#22c55e"/><circle cx="46" cy="28" r="2" fill="#22c55e"/><circle cx="44" cy="45" r="2.6" fill="#22c55e"/>${AV_EYES(32)}<circle cx="29" cy="40" r="1" fill="#166534"/><circle cx="35" cy="40" r="1" fill="#166534"/><path d="M24 45q8 6 16 0" stroke="#166534" stroke-width="2" fill="none" stroke-linecap="round"/><path d="M27 46.5l1.5 2.4 1.5-2 M34 47l1.5 2 1.5-2.4" stroke="#fff" stroke-width="1.2" fill="none"/>` },
  robot: { name: 'Rô-bốt', bg: '#e5e7eb', art: `<path d="M32 9v8" stroke="#475569" stroke-width="3" stroke-linecap="round"/><circle cx="32" cy="8" r="3.5" fill="#ef4444"/><rect x="8.5" y="27" width="6" height="13" rx="2.5" fill="#64748b"/><rect x="49.5" y="27" width="6" height="13" rx="2.5" fill="#64748b"/><rect x="14" y="17" width="36" height="33" rx="9" fill="#94a3b8"/><rect x="18" y="23" width="28" height="15" rx="6" fill="#1e293b"/><circle cx="25.5" cy="30.5" r="4" fill="#38bdf8"/><circle cx="38.5" cy="30.5" r="4" fill="#38bdf8"/><circle cx="26.6" cy="29.4" r="1.3" fill="#fff"/><circle cx="39.6" cy="29.4" r="1.3" fill="#fff"/><rect x="24" y="41" width="16" height="5" rx="2.5" fill="#475569"/><path d="M28 41v5 M32 41v5 M36 41v5" stroke="#94a3b8" stroke-width="1.2"/>` },
  cactus: { name: 'Xương rồng', bg: '#fee2e2', art: `<path d="M24 31h-5a5 5 0 0 1-5-5v-7a3 3 0 0 1 6 0v6h4z M40 27h5a5 5 0 0 0 5-5v-5a3 3 0 0 0-6 0v4h-4z" fill="#22c55e"/><rect x="23" y="12" width="18" height="34" rx="9" fill="#22c55e"/><path d="M28 18v4 M36 20v4 M32 34v3" stroke="#15803d" stroke-width="1.4" stroke-linecap="round"/><circle cx="32" cy="11.5" r="3.6" fill="#f472b6"/><circle cx="32" cy="11.5" r="1.4" fill="#fde047"/>${AV_EYES(27, 28.5, 35.5, 1.8)}<path d="M29.5 31q2.5 2.4 5 0" stroke="#14532d" stroke-width="1.4" fill="none" stroke-linecap="round"/><path d="M18 46h28l-3 13H21z" fill="#c2410c"/><rect x="16" y="43" width="32" height="6" rx="2.5" fill="#ea580c"/>` },
};
function avatarSVG(key) {
  const a = AVATARS[key] || AVATARS.cat;
  return `<svg viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="32" fill="${a.bg}"/>${a.art}</svg>`;
}
/** Ảnh hồ sơ riêng: cắt vuông ở giữa, thu về 320×320, nén JPEG ~20–40 KB */
async function makeAvatarPhoto(file) {
  if (!file || !/^image\//.test(file.type)) throw new Error('Không phải file ảnh');
  let src, w, h;
  try { src = await createImageBitmap(file, { imageOrientation: 'from-image' }); w = src.width; h = src.height; }
  catch (e) {
    src = await new Promise((res, rej) => { const img = new Image(); img.onload = () => res(img); img.onerror = rej; img.src = URL.createObjectURL(file); });
    w = src.naturalWidth; h = src.naturalHeight;
  }
  const side = Math.min(w, h), S = 320;
  const c = document.createElement('canvas'); c.width = S; c.height = S;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, S, S);
  ctx.drawImage(src, (w - side) / 2, (h - side) / 2, side, side, 0, 0, S, S);
  if (src.close) src.close();
  return c.toDataURL('image/jpeg', 0.82);
}
function pickAvatarPhoto(capture) {
  const inp = document.createElement('input');
  inp.type = 'file'; inp.accept = 'image/*';
  if (capture) inp.setAttribute('capture', 'user'); // camera trước để chụp chân dung
  inp.onchange = async () => {
    try {
      const data = await makeAvatarPhoto(inp.files[0]);
      state.settings.avatarPhoto = data; state.settings.avatarType = 'photo';
      await saveSettings(); applySettings(); render(); toast('Đã đổi ảnh hồ sơ ✓');
    } catch (e) { console.error(e); toast('Không đọc được ảnh này'); }
  };
  inp.click();
}
function refreshAccountCard() { // cập nhật thẻ hồ sơ khi đang gõ tên (không vẽ lại cả trang)
  const a = $('acctAvatar'); if (a) a.innerHTML = avatarHTML(72);
  $('btnAccount').innerHTML = avatarHTML(34);
}
function updateGreeting() {
  const g = $('greet'), s = state.settings;
  if (!g) return;
  const name = String(s.name || '').trim().split(/\s+/).pop();
  if (state.tab !== 'quick' || !name) { g.hidden = true; return; }
  const h = new Date().getHours();
  g.textContent = `Chào buổi ${h < 11 ? 'sáng' : h < 13 ? 'trưa' : h < 18 ? 'chiều' : 'tối'}, ${name}!`;
  g.hidden = false;
}

/** Đang trong khung giờ Không làm phiền? (hỗ trợ khung qua đêm, ví dụ 22:00 → 06:30) */
function inQuietHours(date = new Date()) {
  const s = state.settings;
  if (!s.quietEnabled) return false;
  const toMin = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
  const now = date.getHours() * 60 + date.getMinutes(), a = toMin(s.quietStart), b = toMin(s.quietEnd);
  if (a === b) return false;
  return a < b ? now >= a && now < b : now >= a || now < b;
}

/* ---------- Mã PIN ---------- */
let pinResolve = null, pinBuf = '', lockUntil = 0, isLocked = false, hiddenAt = null;

/** Băm mã PIN bằng SHA-256 kèm muối ngẫu nhiên – không bao giờ lưu mã PIN thật */
async function hashPin(pin, salt) {
  const text = `sotay:${salt}:${pin}`;
  if (window.crypto && crypto.subtle) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  // Dự phòng khi trang không chạy https (crypto.subtle không có): băm FNV đơn giản
  let h = 2166136261;
  for (let i = 0; i < 2000; i++) for (const c of text) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
  return 'f' + (h >>> 0).toString(16);
}
const checkPin = async (pin) => (await hashPin(pin, state.settings.pinSalt)) === state.settings.pinHash;

function drawPinDots() { $('pinDots').querySelectorAll('i').forEach((d, i) => d.classList.toggle('on', i < pinBuf.length)); }
/** Hiện bàn phím PIN, trả về 4 số người dùng nhập (null nếu bấm Huỷ, '__forgot__' nếu bấm Quên mã) */
function pinPrompt({ title, sub = '', err = '', cancellable = false, forgot = false }) {
  return new Promise((resolve) => {
    pinResolve = resolve; pinBuf = '';
    $('lockTitle').textContent = title; $('lockSub').textContent = sub; $('lockErr').textContent = err;
    $('pinCancel').textContent = cancellable ? 'Huỷ' : ''; $('pinCancel').disabled = !cancellable;
    $('lockForgot').hidden = !forgot;
    $('lockAvatar').innerHTML = avatarHTML(64);
    drawPinDots();
    $('lock').hidden = false;
  });
}
function hideLock() { $('lock').hidden = true; pinResolve = null; }
function pinFinish(v) { const r = pinResolve; pinResolve = null; if (r) r(v); }
function pinKey(k) {
  if (!pinResolve) return;
  if (k === 'cancel') { if (!$('pinCancel').disabled) pinFinish(null); return; }
  if (Date.now() < lockUntil) return;
  if (k === 'del') pinBuf = pinBuf.slice(0, -1);
  else if (/^\d$/.test(k) && pinBuf.length < 4) { pinBuf += k; vibrate(8); }
  drawPinDots();
  if (pinBuf.length === 4) { const v = pinBuf; setTimeout(() => pinFinish(v), 150); }
}
function shakeDots() { const d = $('pinDots'); d.classList.remove('shake'); void d.offsetWidth; d.classList.add('shake'); vibrate([60, 40, 60]); }

/** Khoá toàn app: chỉ mở khi nhập đúng mã */
async function lockApp() {
  if (isLocked || !state.settings.pinEnabled) return;
  isLocked = true; state.privateUnlocked = false;
  document.documentElement.setAttribute('data-locked', '');
  let fails = 0, err = '';
  for (;;) {
    const name = String(state.settings.name || '').trim().split(/\s+/).pop();
    const v = await pinPrompt({ title: name ? `Chào ${name}` : 'Sổ Tay đang khoá', sub: 'Nhập mã PIN 4 số để mở', err, forgot: true });
    if (v === '__forgot__') { if (await forgotPin()) return; err = ''; continue; }
    if (v && await checkPin(v)) break;
    fails++; shakeDots();
    if (fails % 5 === 0) {
      lockUntil = Date.now() + 30000;
      err = 'Sai 5 lần. Vui lòng đợi 30 giây';
      const t = setInterval(() => {
        const left = Math.ceil((lockUntil - Date.now()) / 1000);
        $('lockErr').textContent = left > 0 ? `Sai 5 lần. Vui lòng đợi ${left} giây` : '';
        if (left <= 0) clearInterval(t);
      }, 500);
    } else err = `Sai mã PIN (lần ${fails})`;
  }
  hideLock(); isLocked = false;
  document.documentElement.removeAttribute('data-locked');
  render();
}
/** Quên mã PIN: chỉ có thể đặt lại bằng cách xoá dữ liệu trên máy (vì mã không lưu dạng đọc được) */
async function forgotPin() {
  const a = await ask('Mã PIN không thể khôi phục vì app chỉ lưu dạng mã băm.\nĐể dùng tiếp, cần xoá TOÀN BỘ dữ liệu trên máy này.', [
    { label: 'Quay lại', value: false, cls: 'ghost' }, { label: 'Xoá & đặt lại', value: true, cls: 'danger' }]);
  if (!a) return false;
  const b = await ask('Xác nhận lần 2: mọi ghi chú, nhắc hẹn sẽ mất vĩnh viễn. Tiếp tục?', [
    { label: 'Không', value: false, cls: 'ghost' }, { label: 'Xoá hết', value: true, cls: 'danger' }]);
  if (!b) return false;
  await factoryReset(); return true;
}
/** Bật mã PIN: nhập 2 lần cho khớp */
async function setupPin({ change = false } = {}) {
  const a = await pinPrompt({ title: change ? 'Mã PIN mới' : 'Đặt mã PIN', sub: 'Chọn 4 số dễ nhớ với bạn', cancellable: true });
  if (!a) { hideLock(); return false; }
  const b = await pinPrompt({ title: 'Nhập lại mã PIN', sub: 'Để chắc bạn không gõ nhầm', cancellable: true });
  if (!b) { hideLock(); return false; }
  if (a !== b) { hideLock(); toast('Hai lần nhập không khớp, hãy thử lại'); return false; }
  const s = state.settings;
  s.pinSalt = uid() + uid(); s.pinHash = await hashPin(a, s.pinSalt); s.pinEnabled = true;
  await saveSettings();
  hideLock(); state.privateUnlocked = true;
  toast(change ? 'Đã đổi mã PIN' : 'Đã bật khoá PIN ✓'); render();
  return true;
}
/** Hỏi mã hiện tại trước khi tắt/đổi mã hoặc mở ghi chú riêng tư */
async function verifyPin(title = 'Nhập mã PIN hiện tại', sub = '') {
  let err = '';
  for (let i = 0; i < 3; i++) {
    const v = await pinPrompt({ title, sub, err, cancellable: true });
    if (!v) { hideLock(); return false; }
    if (await checkPin(v)) { hideLock(); return true; }
    shakeDots(); err = 'Sai mã PIN';
  }
  hideLock(); toast('Sai mã PIN quá 3 lần'); return false;
}
async function togglePin() {
  if (!state.settings.pinEnabled) { await setupPin(); return; }
  if (!(await verifyPin('Tắt khoá PIN', 'Nhập mã hiện tại để xác nhận'))) return;
  const s = state.settings;
  s.pinEnabled = false; s.pinHash = null; s.pinSalt = null;
  await saveSettings(); toast('Đã tắt khoá PIN'); render();
}
async function changePin() { if (await verifyPin()) await setupPin({ change: true }); }
/** Mở khoá các ghi chú Riêng tư cho tới khi rời app */
async function unlockPrivate() {
  if (state.privateUnlocked || !state.settings.pinEnabled) return true;
  const ok = await verifyPin('Ghi chú riêng tư', 'Nhập mã PIN để xem');
  if (ok) { state.privateUnlocked = true; render(); }
  return ok;
}

/* ---------- Hệ thống ---------- */
/** Xoá toàn bộ dữ liệu + cài đặt, đưa app về như mới cài */
async function factoryReset() {
  try { await dbClear(); await tx('meta', 'readwrite', (s) => s.clear()); } catch (e) { console.error(e); }
  try { ['sotay-ui', 'sotay-tab'].forEach((k) => localStorage.removeItem(k)); } catch (e) { /* bỏ qua */ }
  location.reload();
}
async function resetAppFlow() {
  const a = await ask('Đặt lại ứng dụng sẽ xoá TOÀN BỘ ghi chú, nhắc hẹn, note nhanh và cài đặt trên máy này.', [
    { label: 'Huỷ', value: false, cls: 'ghost' }, { label: 'Tiếp tục', value: true, cls: 'danger' }]);
  if (!a) return;
  if (state.settings.pinEnabled && !(await verifyPin('Xác nhận bằng mã PIN'))) return;
  const b = await ask('Xác nhận lần 2: thao tác này KHÔNG thể hoàn tác.\nBạn đã xuất file sao lưu chưa?', [
    { label: 'Để sau', value: false, cls: 'ghost' }, { label: 'Xoá & đặt lại', value: true, cls: 'danger' }]);
  if (b) factoryReset();
}
async function resetSettingsFlow() {
  const ok = await ask('Đưa giao diện, font, chuông báo về mặc định?\n(Giữ nguyên tài khoản, mã PIN và dữ liệu.)', [
    { label: 'Huỷ', value: false, cls: 'ghost' }, { label: 'Khôi phục', value: true }]);
  if (!ok) return;
  const keep = ['name', 'email', 'avatarColor', 'pinEnabled', 'pinHash', 'pinSalt', 'lockAfter'];
  const s = Object.assign({}, DEFAULT_SETTINGS);
  keep.forEach((k) => { s[k] = state.settings[k]; });
  state.settings = sanitizeSettings(s); state.noteView = s.noteView; updateViewButton();
  await saveSettings(); applySettings(); render(); toast('Đã khôi phục cài đặt mặc định');
}
/** Ước tính dung lượng dữ liệu */
async function storageInfo() {
  const json = JSON.stringify(state.items);
  const own = new Blob([json]).size;
  let quota = null, usage = null;
  try { if (navigator.storage && navigator.storage.estimate) ({ quota, usage } = await navigator.storage.estimate()); } catch (e) { /* bỏ qua */ }
  return { own, usage, quota };
}
const fmtBytes = (b) => (b == null ? '—' : b < 1024 ? b + ' B' : b < 1048576 ? (b / 1024).toFixed(1) + ' KB' : b < 1073741824 ? (b / 1048576).toFixed(1) + ' MB' : (b / 1073741824).toFixed(1) + ' GB');

/** Vẽ trang Cài đặt */
function renderSettings() {
  const s = state.settings;
  const seg = (key, opts) => `<div class="seg">${opts.map(([v, l]) => `<button data-set="${key}" data-val="${esc(String(v))}" aria-pressed="${String(s[key]) === String(v)}">${esc(l)}</button>`).join('')}</div>`;
  const chips = (key, opts) => `<div class="tag-pick">${opts.map(([v, l]) => `<button class="chip" data-set="${key}" data-val="${esc(String(v))}" aria-pressed="${String(s[key]) === String(v)}">${esc(l)}</button>`).join('')}</div>`;
  const sw = (act, on, label, sub, disabled = false) => `<div class="set-row"><div><b>${label}</b><span>${sub}</span></div><button class="switch" data-act="${act}" aria-pressed="${on}" aria-label="${label}" ${disabled ? 'disabled' : ''}></button></div>`;
  const counts = { quick: active('quick').length, note: active('note').length, reminder: active('reminder').length };
  const priv = state.items.filter((x) => x.private && x.status !== 'trashed').length;
  loadFontPreviews();
  return `
  <section class="panel">
    <h3>${icon('user')} Tài khoản</h3>
    <div class="acct">
      <span id="acctAvatar">${avatarHTML(72)}</span>
      <div><b id="acctName">${esc(s.name || 'Chưa đặt tên')}</b><span id="acctMail">${esc(s.email || 'Hồ sơ lưu trên máy này')}</span></div>
    </div>
    <div class="row-btns">
      <button class="btn ghost sm" data-act="avatar-cam">${icon('camera')} Chụp ảnh</button>
      <button class="btn ghost sm" data-act="avatar-file">${icon('image')} Chọn ảnh từ máy</button>
      ${s.avatarType !== 'initial' ? `<button class="btn text-danger sm" data-act="avatar-clear">Bỏ ảnh</button>` : ''}
    </div>

    <label class="f-label">Hoặc chọn 1 trong 10 ảnh mẫu</label>
    <div class="avatar-grid">${Object.entries(AVATARS).map(([k, a]) => `<button class="av-opt" data-act="avatar-preset" data-val="${k}" aria-pressed="${s.avatarType === 'preset' && s.avatarPreset === k}" aria-label="${a.name}" title="${a.name}">${avatarSVG(k)}</button>`).join('')}</div>

    <label class="f-label" for="setName">Tên hiển thị</label>
    <input class="f-input" id="setName" data-set="name" value="${esc(s.name)}" maxlength="60" placeholder="Ví dụ: Nguyễn Văn An" autocomplete="name" enterkeyhint="done">
    <label class="f-label" for="setMail">Email hoặc số điện thoại (không bắt buộc)</label>
    <input class="f-input" id="setMail" data-set="email" value="${esc(s.email)}" maxlength="80" placeholder="ban@vidu.com" autocomplete="email" inputmode="email">
    ${s.avatarType === 'initial' ? `<label class="f-label">Màu nền chữ cái đại diện</label>
    <div class="swatches">${Object.entries(ACCENTS).map(([k, a]) => `<button class="swatch" style="--card:${a.hex}" data-set="avatarColor" data-val="${k}" aria-pressed="${s.avatarColor === k}" aria-label="${a.name}"></button>`).join('')}</div>` : ''}
    <p class="hint">App chạy offline nên hồ sơ chỉ nằm trên máy này. Muốn chuyển sang máy khác, dùng “Xuất file .json” ở mục Tiện ích.</p>
  </section>

  <section class="panel">
    <h3>${icon('lock')} Bảo mật</h3>
    ${sw('pin-toggle', s.pinEnabled, 'Khoá app bằng mã PIN 4 số', s.pinEnabled ? 'Đang bật · mã lưu dạng băm SHA-256' : 'Bảo vệ toàn bộ app và ghi chú riêng tư')}
    ${s.pinEnabled ? `
      <label class="f-label">Tự khoá khi rời app quá</label>
      ${seg('lockAfter', [[0, 'Ngay'], [1, '1 phút'], [5, '5 phút'], [15, '15 phút']])}
      <div class="row-btns" style="margin-top:12px">
        <button class="btn ghost sm" data-act="pin-change">Đổi mã PIN</button>
        <button class="btn ghost sm" data-act="lock-now">${icon('lock')} Khoá ngay</button>
      </div>` : ''}
    <p class="hint">Ghi chú riêng tư: mở ghi chú → bấm biểu tượng ổ khoá. Hiện có ${priv} ghi chú riêng tư${s.pinEnabled ? '' : ' (cần bật mã PIN để khoá được)'}.</p>
  </section>

  <section class="panel">
    <h3>${icon('apps')} Khởi động &amp; hiển thị</h3>
    <label class="f-label">Mở app vào màn</label>
    ${chips('startTab', [['last', 'Màn dùng lần trước'], ['quick', 'Note nhanh'], ['notes', 'Ghi chú'], ['rem', 'Nhắc hẹn']])}
    <label class="f-label">Chế độ sáng/tối</label>
    ${seg('theme', [['auto', 'Theo hệ thống'], ['light', 'Sáng'], ['dark', 'Tối']])}
    <label class="f-label">Màu chủ đạo</label>
    <div class="accent-grid">${Object.entries(ACCENTS).map(([k, a]) => `<button class="accent-opt" data-set="accent" data-val="${k}" aria-pressed="${s.accent === k}" style="--a:${a.hex}"><span></span>${a.name}</button>`).join('')}</div>
    <label class="f-label">Mật độ hiển thị</label>
    ${seg('density', [['comfortable', 'Thoáng'], ['compact', 'Gọn']])}
    <label class="f-label">Kiểu xem ghi chú</label>
    ${seg('noteView', [['grid', 'Lưới 2 cột'], ['list', 'Danh sách']])}
    <label class="f-label">Định dạng giờ</label>
    ${seg('timeFormat', [['24h', '24 giờ · 14:30'], ['12h', '12 giờ · 2:30 CH']])}
    <label class="f-label">Ngày đầu tuần (lịch tháng)</label>
    ${seg('weekStart', [['mon', 'Thứ 2'], ['sun', 'Chủ nhật']])}
    ${sw('toggle-vibrate', s.vibrate, 'Rung phản hồi', 'Rung nhẹ khi tích xong, xoá, báo thức', !navigator.vibrate)}
  </section>

  <section class="panel">
    <h3>${icon('note')} Font chữ</h3>
    <label class="f-label">Cỡ chữ</label>
    ${seg('fontScale', [[0.9, 'Nhỏ'], [1, 'Vừa'], [1.12, 'Lớn'], [1.25, 'Rất lớn']])}
    <label class="f-label">Kiểu chữ</label>
    <div class="font-list">${Object.entries(FONTS).map(([k, f]) => `<button class="font-opt" data-set="font" data-val="${k}" aria-pressed="${s.font === k}" style="font-family:${f.css}"><b>${esc(f.name)}</b><span>Họp giao ban lúc 8:00 – Đã hoàn thành 3/5 việc</span></button>`).join('')}</div>
    <p class="hint">Font khác “Mặc định của máy” cần mạng ở lần chọn đầu, sau đó dùng được offline.</p>
  </section>

  <section class="panel">
    <h3>${icon('bell')} Thông báo &amp; chuông báo</h3>
    <label class="f-label">Âm báo (bấm để nghe thử)</label>
    ${chips('sound', Object.entries(SOUNDS))}
    <label class="f-label" for="setVol">Âm lượng</label>
    <div class="range-row"><input type="range" id="setVol" data-set="volume" min="0" max="1" step="0.05" value="${s.volume}"><output id="volOut">${Math.round(s.volume * 100)}%</output></div>
    <label class="f-label">Thời gian hoãn (Snooze) mặc định</label>
    ${seg('snoozeMin', [[5, '5 phút'], [10, '10 phút'], [15, '15 phút'], [30, '30 phút']])}
    <label class="f-label">Mức ưu tiên mặc định cho nhắc hẹn mới</label>
    <div class="seg prio">${Object.entries(PRIORITY).map(([k, v]) => `<button data-set="defaultPriority" data-val="${k}" data-v="${k}" aria-pressed="${s.defaultPriority === k}">${v}</button>`).join('')}</div>
    ${sw('toggle-quiet', s.quietEnabled, `${icon('moonz')} Không làm phiền`, s.quietEnabled ? (inQuietHours() ? 'Đang trong giờ yên lặng: chỉ hiện, không kêu, không rung' : 'Trong khung giờ này chỉ hiện nhắc, không kêu') : 'Tắt tiếng chuông vào ban đêm')}
    ${s.quietEnabled ? `
      <div class="time-pair" style="margin-top:10px">
        <input class="f-input" type="time" data-set="quietStart" value="${esc(s.quietStart)}" aria-label="Bắt đầu">
        <span>đến</span>
        <input class="f-input" type="time" data-set="quietEnd" value="${esc(s.quietEnd)}" aria-label="Kết thúc">
      </div>` : ''}
  </section>

  <section class="panel">
    <h3>${icon('cloud')} Đồng bộ đám mây</h3>
    <p>Miễn phí, dùng chung dữ liệu giữa điện thoại và máy tính. Khi gộp, bản sửa mới hơn luôn thắng.</p>
    ${seg('syncMethod', [['off', 'Tắt'], ['gist', 'GitHub Gist'], ['gas', 'Google Sheets']])}
    ${s.syncMethod === 'gist' ? `
      <label class="f-label" for="gTok">Personal Access Token (quyền “gist”)</label>
      <input class="f-input" id="gTok" type="password" data-set="gistToken" value="${esc(s.gistToken)}" placeholder="ghp_… hoặc github_pat_…" autocomplete="off" spellcheck="false">
      <label class="f-label" for="gId">Gist ID</label>
      <input class="f-input" id="gId" data-set="gistId" value="${esc(s.gistId)}" placeholder="Để trống: app tự tạo Gist riêng tư mới" autocomplete="off" spellcheck="false">
      <p class="hint">Tạo token: github.com → Settings → Developer settings → Personal access tokens → Tokens (classic) → Generate → chỉ tích quyền <b>gist</b>. Dùng cùng token + Gist ID trên mọi máy.</p>` : ''}
    ${s.syncMethod === 'gas' ? `
      <label class="f-label" for="gUrl">Web App URL của Apps Script</label>
      <input class="f-input" id="gUrl" type="url" data-set="gasUrl" value="${esc(s.gasUrl)}" placeholder="https://script.google.com/macros/s/…/exec" autocomplete="off" spellcheck="false">
      <label class="f-label" for="gKey">Mã bí mật (trùng với KEY trong Apps Script)</label>
      <input class="f-input" id="gKey" type="password" data-set="gasKey" value="${esc(s.gasKey)}" placeholder="doi-ma-bi-mat-nay" autocomplete="off" spellcheck="false">
      <details class="code-box"><summary>Hướng dẫn &amp; mã Apps Script (sao chép 1 chạm)</summary>
        <ol class="steps"><li>Tạo Google Sheet mới → <b>Tiện ích mở rộng → Apps Script</b>.</li><li>Xoá code mẫu, dán mã bên dưới, đổi <b>KEY</b> thành mã bí mật của bạn.</li><li><b>Triển khai → Tùy chọn triển khai mới → Ứng dụng web</b>, Thực thi: <i>Tôi</i>, Truy cập: <i>Bất kỳ ai</i>.</li><li>Cấp quyền, sao chép URL kết thúc bằng <b>/exec</b> dán vào ô trên.</li></ol>
        <button class="btn ghost sm" data-act="copy-gas">Sao chép mã</button>
        <pre><code>${esc(APPS_SCRIPT_CODE)}</code></pre>
      </details>` : ''}
    ${s.syncMethod !== 'off' ? `
      <div class="status-line" id="syncStatus" style="margin-top:12px"></div>
      <div class="row-btns">
        <button class="btn" data-act="sync-push">${icon('cloud')} Đẩy lên</button>
        <button class="btn ghost" data-act="sync-pull">Tải về</button>
      </div>
      ${sw('toggle-autosync', s.autoSync, 'Tự động đồng bộ khi có mạng', 'Khi mở app, khi có mạng trở lại và 20 giây sau mỗi lần sửa')}
      <p class="hint">Token/mã bí mật chỉ lưu trên máy này và không nằm trong file sao lưu .json.</p>` : ''}
  </section>

  <section class="panel">
    <h3>${icon('archive')} Quản lý hệ thống</h3>
    <label class="f-label">Nhắc xuất file sao lưu (.json)</label>
    ${seg('backupRemind', [[0, 'Tắt'], [7, '7 ngày'], [15, '15 ngày'], [30, '30 ngày']])}
    <p class="hint" id="backupAge"></p>
    <label class="f-label">Tự xoá vĩnh viễn mục trong Thùng rác sau</label>
    ${seg('trashDays', [[7, '7 ngày'], [15, '15 ngày'], [30, '30 ngày']])}
    <label class="f-label">Bản ghi &amp; dung lượng</label>
    <div class="kv">
      <span>Note nhanh</span><b>${counts.quick}</b>
      <span>Ghi chú</span><b>${counts.note}</b>
      <span>Nhắc hẹn</span><b>${counts.reminder}</b>
      <span>Lưu trữ / Thùng rác</span><b>${state.items.filter((x) => x.status === 'archived').length} / ${state.items.filter((x) => x.status === 'trashed').length}</b>
      <span>Tổng số bản ghi</span><b>${state.items.length}</b>
      <span>Dữ liệu của bạn</span><b id="stOwn">…</b>
      <span>Trình duyệt đang dùng</span><b id="stUse">…</b>
    </div>
    <div class="storage-bar"><i id="stBar" style="width:0"></i></div>
    <p class="hint" id="stQuota"></p>
    <div class="row-btns" style="margin-top:10px"><button class="btn ghost sm" data-act="reset-settings">Khôi phục cài đặt mặc định</button></div>
  </section>

  <section class="panel danger-zone">
    <h3>Đặt lại ứng dụng</h3>
    <p>Xoá toàn bộ dữ liệu và cài đặt trên máy này, đưa app về như mới cài. Có 2 bước xác nhận.</p>
    <button class="btn danger" data-act="reset-app">Đặt lại ứng dụng</button>
  </section>
  <p class="hint" style="text-align:center">Sổ Tay v1.2 · mọi thay đổi được lưu tự động</p>`;
}
/** Điền số liệu dung lượng (bất đồng bộ) */
function fillStorage() {
  storageInfo().then(({ own, usage, quota }) => {
    if (!$('stOwn')) return;
    $('stOwn').textContent = fmtBytes(own);
    $('stUse').textContent = fmtBytes(usage);
    if (quota) {
      $('stBar').style.width = Math.max(1, Math.min(100, (usage / quota) * 100)).toFixed(1) + '%';
      $('stQuota').textContent = `Dung lượng tối đa trình duyệt cho phép: ${fmtBytes(quota)}`;
    }
  });
}

/* =========================================================
   11c. TÍNH NĂNG DI ĐỘNG: giọng nói, ảnh, chia sẻ, vuốt, lịch tháng, mẫu, nhắc sao lưu
   ========================================================= */

/* ---------- Ghi chú bằng giọng nói (Web Speech API, tiếng Việt) ---------- */
let recog = null, recogTarget = null, recogBtn = null, recogBase = '';
const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;

/** Bật/tắt nhận giọng nói, chữ được chèn vào ô textarea/input đích */
function toggleDictation(target, btn, onText) {
  if (recog) { stopDictation(); if (recogTarget === target) return; }
  if (!SpeechRec) { toast('Máy này chưa hỗ trợ nhập bằng giọng nói. Hãy dùng Chrome trên Android hoặc Safari iOS 14.5+'); return; }
  try {
    recog = new SpeechRec();
    recog.lang = 'vi-VN'; recog.continuous = true; recog.interimResults = true;
    recogTarget = target; recogBtn = btn;
    recogBase = target.value ? target.value.replace(/\s*$/, ' ') : '';
    let finalText = '';
    recog.onresult = (e) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) finalText += r[0].transcript.trim() + ' ';
        else interim += r[0].transcript;
      }
      target.value = recogBase + finalText + interim;
      if (target.tagName === 'TEXTAREA') autosize(target);
      if (onText) onText();
    };
    recog.onerror = (e) => {
      const msg = { 'not-allowed': 'Chưa cho phép dùng micro. Hãy bật quyền micro cho trang này.', 'no-speech': 'Không nghe thấy giọng nói, thử lại nhé.', 'network': 'Nhận giọng nói cần kết nối mạng.', 'audio-capture': 'Không tìm thấy micro.' }[e.error];
      if (msg) toast(msg);
      stopDictation();
    };
    recog.onend = () => { if (recog) stopDictation(); };
    recog.start();
    btn.classList.add('rec'); btn.setAttribute('aria-pressed', 'true');
    vibrate(15);
    toast('Đang nghe… nói tiếng Việt, bấm micro lần nữa để dừng');
  } catch (e) { console.error(e); toast('Không bật được micro'); stopDictation(); }
}
function stopDictation() {
  const r = recog; recog = null;
  if (r) { try { r.stop(); } catch (e) { /* bỏ qua */ } }
  if (recogBtn) { recogBtn.classList.remove('rec'); recogBtn.setAttribute('aria-pressed', 'false'); }
  recogTarget = null; recogBtn = null;
}
const micBtn = (id, label = 'Nhập bằng giọng nói') => `<button type="button" class="icon-btn mic" id="${id}" aria-label="${label}" aria-pressed="false">${icon('mic')}</button>`;

/* ---------- Ảnh đính kèm: nén bằng Canvas trước khi lưu ---------- */
const MAX_IMAGES = 10, MAX_SIDE = 1280, JPEG_Q = 0.72;
/** Nén ảnh về cạnh dài tối đa 1280px, JPEG chất lượng 72% → thường còn 100–250 KB */
async function compressImage(file) {
  if (!file || !/^image\//.test(file.type)) throw new Error('Không phải file ảnh');
  let src, w, h;
  try {
    src = await createImageBitmap(file, { imageOrientation: 'from-image' }); w = src.width; h = src.height;
  } catch (e) { // Safari cũ: dùng thẻ <img>
    src = await new Promise((res, rej) => { const img = new Image(); img.onload = () => res(img); img.onerror = rej; img.src = URL.createObjectURL(file); });
    w = src.naturalWidth; h = src.naturalHeight;
  }
  const k = Math.min(1, MAX_SIDE / Math.max(w, h));
  const cw = Math.round(w * k), ch = Math.round(h * k);
  const c = document.createElement('canvas'); c.width = cw; c.height = ch;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cw, ch); // nền trắng cho ảnh PNG trong suốt
  ctx.drawImage(src, 0, 0, cw, ch);
  if (src.close) src.close();
  const data = c.toDataURL('image/jpeg', JPEG_Q);
  return { id: uid(), data, w: cw, h: ch, size: Math.round((data.length - 23) * 0.75), origSize: file.size };
}
/** Xem ảnh toàn màn hình */
function openLightbox(data) {
  const box = $('lightbox');
  $('lightboxImg').src = data;
  box.hidden = false;
}

/* ---------- Chia sẻ nhanh (Web Share API) ---------- */
function itemToText(it) {
  const lines = [];
  if (it.type === 'reminder') {
    lines.push(`⏰ ${it.title || 'Nhắc hẹn'}`);
    lines.push(`🗓 ${fmtDue(it.due)}${it.repeat !== 'none' ? ` · ${REPEAT[it.repeat]}` : ''} · Ưu tiên ${PRIORITY[it.priority]}`);
    if (it.body) lines.push('', it.body);
  } else {
    if (it.title) lines.push(it.title.toUpperCase(), '');
    if (it.body) lines.push(it.body);
    if (it.checklist && it.checklist.length) {
      if (it.body) lines.push('');
      it.checklist.forEach((c) => lines.push(`${c.done ? '☑' : '☐'} ${c.text}`));
    }
    if (it.tags && it.tags.length) lines.push('', it.tags.map((t) => '#' + t.replace(/\s+/g, '')).join(' '));
  }
  return lines.join('\n').trim();
}
async function dataURLtoFile(data, name) {
  const res = await fetch(data); const blob = await res.blob();
  return new File([blob], name, { type: blob.type || 'image/jpeg' });
}
/** Mở menu chia sẻ của điện thoại (Zalo, Messenger, Gmail…); máy không hỗ trợ thì sao chép */
async function shareItem(it) {
  if (!it) return;
  if (it.private && !(await unlockPrivate())) return;
  const text = itemToText(it);
  const title = it.title || TYPE_NAME[it.type];
  const P = NativeApp.plugins();
  if (P && P.Share) { try { await P.Share.share({ title, text, dialogTitle: 'Chia sẻ qua' }); } catch (e) { /* người dùng huỷ */ } return; }
  try {
    if (navigator.share) {
      const payload = { title, text };
      if (it.images && it.images.length && navigator.canShare) {
        const files = await Promise.all(it.images.slice(0, 5).map((im, i) => dataURLtoFile(im.data, `anh-${i + 1}.jpg`)));
        if (navigator.canShare({ files, text })) payload.files = files;
      }
      await navigator.share(payload);
      return;
    }
  } catch (e) {
    if (e && e.name === 'AbortError') return; // người dùng tự đóng menu chia sẻ
  }
  try { await navigator.clipboard.writeText(text); toast('Đã sao chép nội dung – dán vào Zalo, Messenger…'); }
  catch (e) { toast('Máy không hỗ trợ chia sẻ hoặc sao chép tự động'); }
}

/* ---------- Vuốt để thao tác ---------- */
/* Vuốt phải: Hoàn thành (nhắc hẹn) / Ghim (ghi chú) / Thành ghi chú (note nhanh)
   Vuốt trái: Lưu trữ (ghi chú) / Xoá (nhắc hẹn, note nhanh) */
const SWIPE_ACTIONS = {
  note: { right: (it) => ({ label: it.pinned ? 'Bỏ ghim' : 'Ghim', icon: 'pin', color: 'var(--accent)', ink: 'var(--accent-ink)' }), left: () => ({ label: 'Lưu trữ', icon: 'archive', color: '#5b6270', ink: '#fff' }) },
  reminder: { right: (it) => ({ label: it.done ? 'Chưa xong' : 'Hoàn thành', icon: 'check', color: 'var(--ok)', ink: '#fff' }), left: () => ({ label: 'Xoá', icon: 'trash', color: 'var(--danger)', ink: '#fff' }) },
  quick: { right: () => ({ label: 'Thành ghi chú', icon: 'note', color: 'var(--accent)', ink: 'var(--accent-ink)' }), left: () => ({ label: 'Xoá', icon: 'trash', color: 'var(--danger)', ink: '#fff' }) },
};
let swipe = null, suppressClickUntil = 0;
function doSwipeAction(it, dir) {
  if (it.type === 'note') {
    if (dir === 'right') { if (it.private && !state.privateUnlocked) { unlockPrivate(); return; } it.pinned = !it.pinned; vibrate(15); saveItem(it); toast(it.pinned ? 'Đã ghim lên đầu' : 'Đã bỏ ghim'); }
    else archiveItem(it.id);
  } else if (it.type === 'reminder') {
    if (dir === 'right') completeReminder(it.id); else trashItem(it.id);
  } else if (it.type === 'quick') {
    if (dir === 'right') quickToNote(it.id); else trashItem(it.id);
  }
}
function setupSwipe() {
  const hint = $('swipeHint');
  const reset = () => {
    if (!swipe) return;
    const el = swipe.el;
    el.style.transition = 'transform .2s'; el.style.transform = '';
    setTimeout(() => { el.style.transition = ''; el.style.zIndex = ''; el.classList.remove('swiping'); }, 200);
    hint.hidden = true; swipe = null;
  };
  document.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || sheetOpen) return;
    const el = e.target.closest('[data-swipe]');
    if (!el || e.target.closest('input,textarea,.mini-check button')) return;
    swipe = { el, id: el.dataset.swipe, x0: e.clientX, y0: e.clientY, dx: 0, active: false, pid: e.pointerId };
  }, { passive: true });
  document.addEventListener('pointermove', (e) => {
    if (!swipe || e.pointerId !== swipe.pid) return;
    const dx = e.clientX - swipe.x0, dy = e.clientY - swipe.y0;
    if (!swipe.active) {
      if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) { swipe = null; return; } // đang cuộn dọc
      if (Math.abs(dx) < 14) return;
      swipe.active = true; swipe.el.classList.add('swiping'); swipe.el.style.zIndex = '6';
      try { swipe.el.setPointerCapture(e.pointerId); } catch (err) { /* bỏ qua */ }
    }
    const it = find(swipe.id); if (!it) return;
    swipe.dx = dx;
    const dir = dx > 0 ? 'right' : 'left';
    const a = SWIPE_ACTIONS[it.type][dir](it);
    const r = swipe.el.getBoundingClientRect();
    const reach = Math.min(Math.abs(dx), r.width * 0.9);
    swipe.el.style.transform = `translateX(${dx > 0 ? reach : -reach}px)`;
    const armed = Math.abs(dx) > Math.min(110, r.width * 0.35);
    if (armed !== swipe.armed) { swipe.armed = armed; if (armed) vibrate(10); }
    Object.assign(hint.style, { left: (r.left - (dx > 0 ? reach : -reach)) + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px', background: a.color, color: a.ink, justifyContent: dir === 'right' ? 'flex-start' : 'flex-end', opacity: armed ? 1 : 0.55 });
    hint.innerHTML = `${icon(a.icon)}<span>${esc(a.label)}</span>`;
    hint.hidden = false;
  }, { passive: true });
  const end = (e) => {
    if (!swipe || (e.pointerId !== undefined && e.pointerId !== swipe.pid)) return;
    if (swipe.active) {
      suppressClickUntil = Date.now() + 350;
      const it = find(swipe.id), dir = swipe.dx > 0 ? 'right' : 'left', armed = swipe.armed;
      reset();
      if (armed && it) doSwipeAction(it, dir);
    } else swipe = null;
  };
  document.addEventListener('pointerup', end);
  document.addEventListener('pointercancel', () => reset());
}

/* ---------- Lịch tháng ---------- */
const calState = { y: new Date().getFullYear(), m: new Date().getMonth(), sel: toLocalISO(new Date()).slice(0, 10) };
const dayKey = (d) => toLocalISO(d).slice(0, 10);
/** Các lần xuất hiện của một nhắc hẹn trong khoảng [start, end] (tính cả việc lặp lại) */
function occurrences(r, start, end) {
  const base = parseLocal(r.due); if (!base) return [];
  if (r.repeat === 'none' || r.done) return base >= start && base <= end ? [base] : [];
  const out = []; const d = new Date(base); const day = base.getDate(); let n = 0;
  while (d <= end && n++ < 400) {
    if (d >= start) out.push(new Date(d));
    if (r.repeat === 'daily') d.setDate(d.getDate() + 1);
    else if (r.repeat === 'weekly') d.setDate(d.getDate() + 7);
    else { d.setDate(1); d.setMonth(d.getMonth() + 1); d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate())); }
  }
  return out;
}
function renderCalendar() {
  const { y, m } = calState;
  const ws = state.settings.weekStart === 'sun' ? 0 : 1;
  const first = new Date(y, m, 1);
  const offset = (first.getDay() - ws + 7) % 7;
  const gridStart = new Date(y, m, 1 - offset);
  const gridEnd = new Date(gridStart); gridEnd.setDate(gridStart.getDate() + 41); gridEnd.setHours(23, 59, 59, 999);
  const rems = active('reminder').filter(matchQuery);
  const byDay = {};
  rems.forEach((r) => occurrences(r, gridStart, gridEnd).forEach((d) => { (byDay[dayKey(d)] = byDay[dayKey(d)] || []).push({ r, d }); }));
  const today = dayKey(new Date());
  const names = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
  const head = Array.from({ length: 7 }, (_, i) => `<span class="${(i + ws) % 7 === 0 ? 'sun' : ''}">${names[(i + ws) % 7]}</span>`).join('');
  let cells = '';
  for (let i = 0; i < 42; i++) {
    const d = new Date(gridStart); d.setDate(gridStart.getDate() + i);
    const k = dayKey(d), list = byDay[k] || [];
    const open = list.filter((x) => !x.r.done);
    const late = open.some((x) => x.d < new Date());
    const dots = open.slice(0, 3).map((x) => `<i class="p-${esc(x.r.priority)}"></i>`).join('') + (list.length > open.length && open.length < 3 ? '<i class="p-done"></i>' : '');
    cells += `<button class="cal-day ${d.getMonth() !== m ? 'out' : ''} ${k === today ? 'today' : ''} ${k === calState.sel ? 'sel' : ''} ${late ? 'late' : ''}" data-act="cal-day" data-day="${k}" aria-label="${d.getDate()}/${d.getMonth() + 1}${list.length ? `, ${list.length} lịch hẹn` : ''}">
      <b>${d.getDate()}</b><span class="dots">${dots}</span></button>`;
  }
  const sel = (byDay[calState.sel] || []).sort((a, b) => a.d - b.d);
  const selDate = parseLocal(calState.sel + 'T00:00');
  const selLabel = selDate ? `${WEEKDAYS[selDate.getDay()]}, ${pad2(selDate.getDate())}/${pad2(selDate.getMonth() + 1)}` : '';
  $('overdueBanner').innerHTML = '';
  $('remList').innerHTML = `
    <div class="cal">
      <div class="cal-head">
        <button class="icon-btn" data-act="cal-prev" aria-label="Tháng trước">‹</button>
        <button class="cal-title" data-act="cal-today">Tháng ${m + 1}, ${y}</button>
        <button class="icon-btn" data-act="cal-next" aria-label="Tháng sau">›</button>
      </div>
      <div class="cal-week">${head}</div>
      <div class="cal-grid">${cells}</div>
    </div>
    <h2 class="group-title">${esc(selLabel)} <span class="n">${sel.length}</span></h2>
    <div class="stack">${sel.length ? sel.map(({ r, d }) => {
      const isOcc = r.repeat !== 'none' && dayKey(d) !== (r.due || '').slice(0, 10);
      return isOcc ? remRowHTML(Object.assign({}, r, { due: toLocalISO(d) }), true) : remRowHTML(r);
    }).join('') : '<p class="hint" style="margin:0 2px">Không có lịch hẹn ngày này.</p>'}</div>
    <button class="btn ghost block" style="margin-top:12px" data-act="cal-add">${icon('plus')} Thêm nhắc hẹn ngày này</button>`;
}

/* ---------- Mẫu ghi chú ---------- */
const BUILTIN_TEMPLATES = [
  { id: 'tpl-day', name: 'Việc cần làm trong ngày', desc: 'Checklist theo ngày', build: () => ({ title: `Việc hôm nay – ${pad2(new Date().getDate())}/${pad2(new Date().getMonth() + 1)}`, color: 'yellow', tags: ['Công việc'], checklist: ['Việc quan trọng nhất', 'Việc thứ hai', 'Việc thứ ba'].map((t) => ({ id: uid(), text: t, done: false })) }) },
  { id: 'tpl-meeting', name: 'Ghi chú cuộc họp', desc: 'Thành phần, nội dung, kết luận, phân công', build: () => ({ title: `Họp ngày ${pad2(new Date().getDate())}/${pad2(new Date().getMonth() + 1)}`, color: 'blue', tags: ['Công việc'], body: 'Thành phần:\n\nNội dung chính:\n- \n\nKết luận:\n', checklist: [{ id: uid(), text: 'Việc cần làm sau họp – người phụ trách – hạn', done: false }] }) },
  { id: 'tpl-shopping', name: 'Danh sách đồ cần mua', desc: 'Checklist mua sắm', build: () => ({ title: 'Đồ cần mua', color: 'green', tags: ['Cá nhân'], checklist: ['Rau, trái cây', 'Thịt, cá', 'Đồ dùng gia đình'].map((t) => ({ id: uid(), text: t, done: false })) }) },
  { id: 'tpl-field', name: 'Kiểm tra hiện trường', desc: 'Địa điểm, hiện trạng, ảnh, việc khắc phục', build: () => ({ title: 'Kiểm tra hiện trường', color: 'orange', tags: ['Công việc', 'Quan trọng'], body: 'Địa điểm:\nNgười kiểm tra:\nHiện trạng:\n', checklist: ['Chụp ảnh trước khi xử lý', 'Kiểm tra thiết bị', 'Chụp ảnh sau khi xử lý', 'Xác nhận với khách hàng'].map((t) => ({ id: uid(), text: t, done: false })) }) },
];
async function getUserTemplates() { try { return (await metaGet('templates')) || []; } catch (e) { return []; } }
async function saveAsTemplate(d) {
  const name = (d.title || 'Mẫu của tôi').slice(0, 60);
  const list = await getUserTemplates();
  list.unshift({ id: 'u-' + uid(), name, body: d.body, color: d.color, tags: d.tags.slice(), checklist: d.checklist.map((c) => c.text).filter(Boolean), title: d.title });
  await metaSet('templates', list.slice(0, 30));
  toast(`Đã lưu “${name}” làm mẫu`);
}
/** Bảng chọn: ghi chú trống hoặc tạo từ mẫu */
async function openTemplatePicker() {
  const user = await getUserTemplates();
  const el = document.createElement('div');
  const row = (id, name, desc, del) => `<div class="tpl-row"><button class="tpl" data-tpl="${esc(id)}"><b>${esc(name)}</b><span>${esc(desc)}</span></button>${del ? `<button class="icon-btn" data-tpl-del="${esc(id)}" aria-label="Xoá mẫu">${icon('trash')}</button>` : ''}</div>`;
  el.innerHTML = `
    <div class="menu-list"><button data-tpl="blank">${icon('note')} Ghi chú trống</button></div>
    <label class="f-label">Mẫu có sẵn</label>
    <div class="tpl-list">${BUILTIN_TEMPLATES.map((t) => row(t.id, t.name, t.desc)).join('')}</div>
    <label class="f-label">Mẫu của bạn</label>
    <div class="tpl-list">${user.length ? user.map((t) => row(t.id, t.name, `${t.checklist.length} mục checklist`, true)).join('') : '<p class="hint" style="margin:0">Mở một ghi chú bất kỳ → nút “Lưu làm mẫu” để thêm mẫu riêng.</p>'}</div>`;
  el.addEventListener('click', async (e) => {
    const del = e.target.closest('[data-tpl-del]');
    if (del) {
      const list = (await getUserTemplates()).filter((t) => t.id !== del.dataset.tplDel);
      await metaSet('templates', list); del.closest('.tpl-row').remove(); toast('Đã xoá mẫu'); return;
    }
    const b = e.target.closest('[data-tpl]'); if (!b) return;
    const id = b.dataset.tpl;
    let extra = {};
    if (id !== 'blank') {
      const bt = BUILTIN_TEMPLATES.find((t) => t.id === id);
      if (bt) extra = bt.build();
      else {
        const ut = user.find((t) => t.id === id);
        if (ut) extra = { title: ut.title || '', body: ut.body || '', color: ut.color, tags: ut.tags || [], checklist: (ut.checklist || []).map((t) => ({ id: uid(), text: t, done: false })) };
      }
    }
    openNoteEditor(null, { preset: extra });
  });
  openSheet('Tạo ghi chú', el);
}

/* ---------- Nhắc sao lưu định kỳ ---------- */
async function checkBackupReminder() {
  const days = state.settings.backupRemind;
  if (!days || !state.items.length) return;
  const [last, firstRun, nag] = await Promise.all([metaGet('lastBackup'), metaGet('firstRun'), metaGet('backupNag')]).catch(() => [null, null, null]);
  const since = last || firstRun || Date.now();
  const due = Date.now() - since > days * 864e5;
  const nagged = nag && Date.now() - nag < 864e5; // tối đa 1 lần mỗi ngày
  state.backupDue = due;
  if (due && !nagged) {
    metaSet('backupNag', Date.now()).catch(() => {});
    setTimeout(() => toast(last ? `Đã ${Math.floor((Date.now() - last) / 864e5)} ngày chưa sao lưu dữ liệu` : 'Bạn chưa sao lưu dữ liệu lần nào', 'Sao lưu', exportData), 1500);
  }
}

/* =========================================================
   11d. ĐỒNG BỘ ĐÁM MÂY (GitHub Gist / Google Sheets), POMODORO, XUẤT PNG & MARKDOWN
   ========================================================= */

/* ---------- Đồng bộ đám mây ---------- */
const SYNC_FILE = 'sotay-data.json';
let syncing = false, syncTimer = null;

/** Ghi nhận mục đã xoá vĩnh viễn để máy khác cũng xoá theo (tránh "sống lại" khi đồng bộ) */
async function addTombstones(ids) {
  if (!ids.length) return;
  try {
    const t = (await metaGet('tombstones')) || {};
    const now = Date.now();
    ids.forEach((id) => { t[id] = now; });
    // chỉ giữ dấu xoá trong 90 ngày
    Object.keys(t).forEach((k) => { if (now - t[k] > 90 * 864e5) delete t[k]; });
    await metaSet('tombstones', t);
  } catch (e) { console.error(e); }
}

/** Gộp dữ liệu 2 phía: cùng id thì bản có updatedAt mới hơn thắng; mục đã xoá vĩnh viễn bị loại */
function mergeData(localItems, localTombs, remote) {
  const tombs = Object.assign({}, localTombs || {});
  Object.entries((remote && remote.tombstones) || {}).forEach(([id, ts]) => { if (typeof ts === 'number' && (!tombs[id] || ts > tombs[id])) tombs[id] = ts; });
  const map = new Map();
  const consider = (it) => {
    if (!it) return;
    const cur = map.get(it.id);
    if (!cur || (it.updatedAt || 0) > (cur.updatedAt || 0)) map.set(it.id, it);
  };
  localItems.forEach(consider);
  ((remote && remote.items) || []).map(normalizeItem).forEach(consider);
  const items = [...map.values()].filter((it) => !(tombs[it.id] && tombs[it.id] >= (it.updatedAt || 0)));
  return { items, tombstones: tombs };
}

/* --- Bộ chuyển cho từng phương thức --- */
const SyncAdapters = {
  gist: {
    headers() {
      const t = state.settings.gistToken.trim();
      if (!t) throw new Error('Chưa nhập GitHub Token');
      return { Authorization: `Bearer ${t}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
    },
    async pull() {
      const id = state.settings.gistId.trim();
      if (!id) return null; // chưa có Gist → coi như đám mây trống
      const res = await fetch(`https://api.github.com/gists/${encodeURIComponent(id)}`, { headers: this.headers(), cache: 'no-store' });
      if (res.status === 404) throw new Error('Không tìm thấy Gist ID này (hoặc token không có quyền)');
      if (res.status === 401) throw new Error('Token GitHub sai hoặc đã hết hạn');
      if (!res.ok) throw new Error(`GitHub báo lỗi ${res.status}`);
      const g = await res.json();
      const f = g.files && g.files[SYNC_FILE];
      if (!f) return null;
      let text = f.content;
      if (f.truncated && f.raw_url) text = await (await fetch(f.raw_url, { cache: 'no-store' })).text(); // file lớn
      return text ? JSON.parse(text) : null;
    },
    async push(payload) {
      const body = JSON.stringify({ description: 'Sổ Tay – dữ liệu đồng bộ', files: { [SYNC_FILE]: { content: JSON.stringify(payload) } } });
      const id = state.settings.gistId.trim();
      const res = await fetch(id ? `https://api.github.com/gists/${encodeURIComponent(id)}` : 'https://api.github.com/gists', {
        method: id ? 'PATCH' : 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, this.headers()),
        body: id ? body : JSON.stringify(Object.assign(JSON.parse(body), { public: false })),
      });
      if (res.status === 401) throw new Error('Token GitHub sai hoặc thiếu quyền "gist"');
      if (!res.ok) throw new Error(`GitHub báo lỗi ${res.status}`);
      const g = await res.json();
      if (!id && g.id) { state.settings.gistId = g.id; await saveSettings(); toast('Đã tạo Gist riêng tư mới để lưu dữ liệu'); }
    },
  },
  gas: {
    url() {
      const u = state.settings.gasUrl.trim();
      if (!/^https:\/\/script\.google(usercontent)?\.com\//.test(u)) throw new Error('Web App URL phải có dạng https://script.google.com/macros/s/…/exec');
      return u;
    },
    async pull() {
      const res = await fetch(`${this.url()}?key=${encodeURIComponent(state.settings.gasKey)}&t=${Date.now()}`, { cache: 'no-store', redirect: 'follow' });
      if (!res.ok) throw new Error(`Apps Script báo lỗi ${res.status}`);
      const j = await res.json();
      if (!j.ok) throw new Error(j.error || 'Apps Script từ chối');
      return j.data || null;
    },
    async push(payload) {
      // Gửi dạng text/plain để tránh bước kiểm tra CORS mà Apps Script không hỗ trợ
      const res = await fetch(this.url(), { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ key: state.settings.gasKey, data: payload }), redirect: 'follow' });
      if (!res.ok) throw new Error(`Apps Script báo lỗi ${res.status}`);
      const j = await res.json().catch(() => ({ ok: true }));
      if (!j.ok) throw new Error(j.error || 'Apps Script từ chối');
    },
  },
};

/** mode: 'push' (Đẩy lên = gộp rồi ghi đè đám mây), 'pull' (Tải về = gộp vào máy), 'both' (tự động) */
async function syncNow(mode = 'both', { silent = false } = {}) {
  const s = state.settings;
  const ad = SyncAdapters[s.syncMethod];
  if (!ad) { if (!silent) toast('Hãy chọn phương thức đồng bộ trước'); return false; }
  if (!navigator.onLine) { if (!silent) toast('Đang offline – sẽ đồng bộ khi có mạng'); return false; }
  if (syncing) return false;
  syncing = true; setSyncStatus('Đang đồng bộ…');
  try {
    const remote = await ad.pull();
    if (remote && remote.app && remote.app !== 'sotay') throw new Error('Dữ liệu trên đám mây không phải của Sổ Tay');
    const localTombs = (await metaGet('tombstones')) || {};
    const merged = mergeData(state.items, localTombs, remote);
    // Ghi phần thay đổi vào máy
    const before = new Map(state.items.map((x) => [x.id, x.updatedAt]));
    const changed = merged.items.filter((x) => before.get(x.id) !== x.updatedAt);
    const removed = state.items.filter((x) => !merged.items.some((m) => m.id === x.id)).map((x) => x.id);
    if (changed.length) await dbPutMany(changed);
    if (removed.length) await dbDeleteMany(removed);
    await metaSet('tombstones', merged.tombstones);
    state.items = merged.items;
    if (mode !== 'pull') {
      await ad.push({ app: 'sotay', version: 2, updatedAt: Date.now(), device: navigator.userAgent.slice(0, 80), items: merged.items, tombstones: merged.tombstones });
    }
    s.lastSync = Date.now(); s.lastSyncError = ''; await saveSettings();
    render();
    if (!silent) toast(mode === 'pull' ? `Đã tải về · ${changed.length} mục cập nhật` : `Đã đồng bộ ${merged.items.length} mục lên đám mây`);
    return true;
  } catch (e) {
    console.error(e);
    s.lastSyncError = e && e.message ? e.message : 'Lỗi không rõ';
    await saveSettings();
    if (!silent) toast('Đồng bộ lỗi: ' + s.lastSyncError);
    if (state.tab === 'more') render();
    return false;
  } finally { syncing = false; setSyncStatus(); }
}
function setSyncStatus(text) {
  const el = $('syncStatus'); if (!el) return;
  const s = state.settings;
  el.textContent = text || (s.lastSyncError ? `⚠ ${s.lastSyncError}` : s.lastSync ? `Đồng bộ gần nhất: ${fmtAgo(s.lastSync)} (${fmtClock(new Date(s.lastSync))})` : 'Chưa đồng bộ lần nào');
  el.className = 'status-line ' + (s.lastSyncError && !text ? 'bad' : s.lastSync && !text ? 'ok' : '');
}
/** Tự đồng bộ: sau khi sửa dữ liệu 20 giây, khi có mạng trở lại, khi mở app */
function scheduleAutoSync() {
  if (!state.settings.autoSync || !SyncAdapters[state.settings.syncMethod]) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => syncNow('both', { silent: true }), 20000);
}
const APPS_SCRIPT_CODE = `// Sổ Tay – máy chủ đồng bộ miễn phí bằng Google Sheets
// 1) Tạo Google Sheet mới → Tiện ích mở rộng → Apps Script → dán toàn bộ code này
// 2) Đổi KEY bên dưới thành mã bí mật của bạn (nhập y hệt vào app)
// 3) Triển khai → Tùy chọn triển khai mới → Loại: Ứng dụng web
//    Thực thi với tư cách: Tôi · Người có quyền truy cập: Bất kỳ ai → Triển khai
// 4) Sao chép "URL ứng dụng web" (…/exec) dán vào app
const KEY = 'doi-ma-bi-mat-nay';
const SIZE = 40000; // mỗi ô tối đa ~50.000 ký tự nên chia nhỏ

function sheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  return ss.getSheetByName('SoTayData') || ss.insertSheet('SoTayData');
}
function out_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
function doGet(e) {
  if ((e.parameter.key || '') !== KEY) return out_({ ok: false, error: 'Sai mã bí mật' });
  const sh = sheet_(), n = sh.getLastRow();
  if (!n) return out_({ ok: true, data: null });
  const text = sh.getRange(1, 1, n, 1).getValues().map(function (r) { return String(r[0]).slice(1); }).join('');
  return out_({ ok: true, data: text ? JSON.parse(text) : null });
}
function doPost(e) {
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const body = JSON.parse(e.postData.contents);
    if (body.key !== KEY) return out_({ ok: false, error: 'Sai mã bí mật' });
    const text = JSON.stringify(body.data), rows = [];
    for (let i = 0; i < text.length; i += SIZE) rows.push(['~' + text.slice(i, i + SIZE)]); // "~" tránh bị hiểu là công thức
    const sh = sheet_(); sh.clear();
    if (rows.length) sh.getRange(1, 1, rows.length, 1).setValues(rows);
    sh.getRange(1, 2).setValue('Cập nhật: ' + new Date().toLocaleString('vi-VN'));
    return out_({ ok: true, savedAt: Date.now() });
  } finally { lock.releaseLock(); }
}`;

/* ---------- Bộ đếm tập trung (Pomodoro) ---------- */
const focus = { itemId: null, title: '', mode: 'work', total: 25 * 60, endsAt: 0, remaining: 25 * 60, paused: true, timer: null, workMin: 25 };
function saveFocus() {
  try { localStorage.setItem('sotay-focus', JSON.stringify({ itemId: focus.itemId, title: focus.title, mode: focus.mode, total: focus.total, endsAt: focus.endsAt, remaining: focus.remaining, paused: focus.paused, workMin: focus.workMin })); } catch (e) { /* bỏ qua */ }
}
function restoreFocus() {
  try {
    const f = JSON.parse(localStorage.getItem('sotay-focus') || 'null');
    if (!f || !f.title) return;
    Object.assign(focus, f);
    if (!focus.paused && focus.endsAt < Date.now()) { focus.remaining = 0; }
    showFocusBar(); tickFocus();
  } catch (e) { /* bỏ qua */ }
}
/** Bắt đầu tập trung cho một nhắc hẹn hoặc ghi chú có checklist */
function startFocus(id, minutes) {
  const it = find(id);
  focus.itemId = id; focus.title = it ? (it.title || shortName(it)) : 'Tập trung';
  focus.workMin = minutes || focus.workMin || 25;
  setFocusPhase('work', focus.workMin);
  showFocusBar(); vibrate(15);
}
function setFocusPhase(mode, minutes) {
  focus.mode = mode; focus.total = minutes * 60; focus.remaining = focus.total;
  focus.paused = false; focus.endsAt = Date.now() + focus.total * 1000;
  saveFocus(); tickFocus();
}
function pauseFocus() {
  if (focus.paused) { focus.paused = false; focus.endsAt = Date.now() + focus.remaining * 1000; }
  else { focus.paused = true; focus.remaining = Math.max(0, Math.round((focus.endsAt - Date.now()) / 1000)); }
  saveFocus(); tickFocus();
}
function resetFocus() { setFocusPhase(focus.mode, focus.mode === 'work' ? focus.workMin : 5); pauseFocus(); }
function closeFocus() {
  clearInterval(focus.timer); focus.timer = null; focus.itemId = null; focus.title = '';
  try { localStorage.removeItem('sotay-focus'); } catch (e) { /* bỏ qua */ }
  $('focusBar').hidden = true; document.body.classList.remove('has-focus');
}
function showFocusBar() {
  $('focusBar').hidden = false; document.body.classList.add('has-focus');
  if (!focus.timer) focus.timer = setInterval(tickFocus, 500);
}
function tickFocus() {
  if (!focus.title) return;
  const left = focus.paused ? focus.remaining : Math.max(0, Math.round((focus.endsAt - Date.now()) / 1000));
  $('focusTime').textContent = `${pad2(Math.floor(left / 60))}:${pad2(left % 60)}`;
  $('focusTitle').textContent = (focus.mode === 'work' ? 'Tập trung · ' : 'Nghỉ ngơi · ') + focus.title;
  $('focusProg').style.width = (100 - (left / focus.total) * 100).toFixed(1) + '%';
  $('focusBar').classList.toggle('break', focus.mode === 'break');
  $('focusPause').innerHTML = icon(focus.paused ? 'play' : 'pause');
  $('focusPause').setAttribute('aria-label', focus.paused ? 'Tiếp tục' : 'Tạm dừng');
  document.querySelectorAll('#focusDur [data-fmin]').forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.fmin === focus.workMin)));
  if (!focus.paused && left <= 0) focusDone();
}
async function focusDone() {
  focus.paused = true; focus.remaining = 0; saveFocus();
  playChime(true); vibrate([400, 150, 400, 150, 400]);
  const it = find(focus.itemId);
  if (document.visibilityState !== 'visible' && 'Notification' in window && Notification.permission === 'granted') {
    try { const reg = await navigator.serviceWorker?.getRegistration(); if (reg) reg.showNotification(focus.mode === 'work' ? '⏱ Hết giờ tập trung!' : '☕ Hết giờ nghỉ', { body: focus.title, tag: 'sotay-focus', icon: 'icons/icon-192.png' }); } catch (e) { /* bỏ qua */ }
  }
  if (focus.mode === 'break') {
    const go = await ask('Hết giờ nghỉ! Bắt đầu phiên tập trung tiếp theo?', [{ label: 'Dừng', value: false, cls: 'ghost' }, { label: `Tập trung ${focus.workMin} phút`, value: true }]);
    if (go) setFocusPhase('work', focus.workMin); else closeFocus();
    return;
  }
  const isRem = it && it.type === 'reminder' && !it.done;
  const isList = it && it.type === 'note' && it.checklist.some((c) => !c.done);
  const btns = [{ label: 'Dừng', value: 'stop', cls: 'ghost' }, { label: 'Nghỉ 5 phút', value: 'break', cls: 'ghost' }];
  if (isRem) btns.push({ label: 'Hoàn thành', value: 'done', cls: 'ok' });
  if (isList) btns.push({ label: 'Tích hết checklist', value: 'done', cls: 'ok' });
  const v = await ask(`Hết ${focus.workMin} phút tập trung cho “${focus.title}”!${isRem || isList ? '\nĐánh dấu công việc là hoàn thành luôn?' : ''}`, btns);
  if (v === 'done') {
    if (isRem) completeReminder(it.id);
    else if (isList) { it.checklist.forEach((c) => { c.done = true; }); saveItem(it); toast('Đã tích hết checklist ✓'); }
    closeFocus();
  } else if (v === 'break') setFocusPhase('break', 5);
  else closeFocus();
}

/* ---------- Xuất ra ảnh PNG (vẽ bằng Canvas) ---------- */
const CARD_HEX = { default: ['#ffffff', '#1b1c21'], yellow: ['#fff3b0', '#4a3e0c'], orange: ['#ffdcc2', '#55301a'], green: ['#d5f2d3', '#1f4227'], blue: ['#cfe6ff', '#1b3552'], purple: ['#e5dcff', '#352a57'], pink: ['#ffd9e6', '#532236'], gray: ['#e6e6e3', '#33343a'] };
/** Ngắt dòng theo độ rộng thật của chữ */
function wrapLines(ctx, text, maxW) {
  const out = [];
  String(text).split('\n').forEach((para) => {
    if (!para.trim()) { out.push(''); return; }
    let line = '';
    para.split(/(\s+)/).forEach((w) => {
      const test = line + w;
      if (ctx.measureText(test).width > maxW && line.trim()) { out.push(line.trimEnd()); line = w.trimStart(); }
      else line = test;
      while (ctx.measureText(line).width > maxW && line.length > 1) { // từ quá dài
        let i = line.length; while (i > 1 && ctx.measureText(line.slice(0, i)).width > maxW) i--;
        out.push(line.slice(0, i)); line = line.slice(i);
      }
    });
    out.push(line.trimEnd());
  });
  return out;
}
async function exportPNG(it) {
  if (!it) return;
  if (it.private && !(await unlockPrivate())) return;
  const dark = document.documentElement.getAttribute('data-theme') === 'dark';
  const bg = (CARD_HEX[it.color] || CARD_HEX.default)[dark ? 1 : 0];
  const ink = dark ? '#f0efea' : '#17181c', mute = dark ? '#b8b7b0' : '#5d5e64';
  const fam = getComputedStyle(document.body).fontFamily;
  try { await document.fonts.ready; } catch (e) { /* bỏ qua */ }
  const W = 1080, P = 72, inner = W - P * 2;
  const c = document.createElement('canvas'); const ctx = c.getContext('2d');
  const F = (w, s) => `${w} ${s}px ${fam}`;
  // Ảnh đính kèm đầu tiên (nếu có)
  let img = null;
  if (it.images && it.images[0]) img = await new Promise((r) => { const i = new Image(); i.onload = () => r(i); i.onerror = () => r(null); i.src = it.images[0].data; });
  // Đo trước để tính chiều cao
  ctx.font = F(800, 60); const tLines = it.title ? wrapLines(ctx, it.title, inner) : [];
  ctx.font = F(400, 40); const bLines = it.body ? wrapLines(ctx, it.body, inner) : [];
  const cl = (it.checklist || []).map((x) => ({ done: x.done, lines: wrapLines(ctx, x.text, inner - 70) }));
  const imgH = img ? Math.round(inner * Math.min(img.height / img.width, 1.1)) : 0;
  let H = P + (img ? imgH + 44 : 0) + tLines.length * 74 + (tLines.length ? 20 : 0) + bLines.length * 58 + (bLines.length ? 24 : 0)
    + cl.reduce((n, x) => n + x.lines.length * 56 + 14, 0) + ((it.tags || []).length ? 80 : 0) + 120 + P;
  H = Math.min(Math.max(H, 600), 8000);
  c.width = W; c.height = H;
  // Nền thẻ
  ctx.fillStyle = dark ? '#111215' : '#f4f4f1'; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = bg; roundRect(ctx, 24, 24, W - 48, H - 48, 48); ctx.fill();
  let y = P + 10;
  if (img) { ctx.save(); roundRect(ctx, P, y, inner, imgH, 28); ctx.clip(); const k = Math.max(inner / img.width, imgH / img.height); ctx.drawImage(img, P + (inner - img.width * k) / 2, y + (imgH - img.height * k) / 2, img.width * k, img.height * k); ctx.restore(); y += imgH + 44; }
  ctx.textBaseline = 'top';
  ctx.fillStyle = ink; ctx.font = F(800, 60);
  tLines.forEach((l) => { ctx.fillText(l, P, y); y += 74; }); if (tLines.length) y += 20;
  ctx.font = F(400, 40); ctx.fillStyle = ink;
  bLines.forEach((l) => { ctx.fillText(l, P, y); y += 58; }); if (bLines.length) y += 24;
  cl.forEach((x) => {
    ctx.lineWidth = 4; ctx.strokeStyle = x.done ? '#1f8f50' : mute; ctx.fillStyle = '#1f8f50';
    roundRect(ctx, P, y + 4, 40, 40, 10); x.done ? ctx.fill() : ctx.stroke();
    if (x.done) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 6; ctx.beginPath(); ctx.moveTo(P + 9, y + 25); ctx.lineTo(P + 18, y + 34); ctx.lineTo(P + 32, y + 15); ctx.stroke(); }
    ctx.fillStyle = x.done ? mute : ink; ctx.font = F(400, 40);
    x.lines.forEach((l, i) => {
      ctx.fillText(l, P + 70, y + i * 56);
      if (x.done) { const w = ctx.measureText(l).width; ctx.fillRect(P + 70, y + i * 56 + 24, w, 3); }
    });
    y += x.lines.length * 56 + 14;
  });
  if ((it.tags || []).length) {
    y += 20; let x = P; ctx.font = F(700, 30);
    it.tags.forEach((t) => {
      const w = ctx.measureText('#' + t).width + 36;
      if (x + w > W - P) return;
      ctx.fillStyle = dark ? 'rgba(255,255,255,.12)' : 'rgba(0,0,0,.08)'; roundRect(ctx, x, y, w, 50, 25); ctx.fill();
      ctx.fillStyle = ink; ctx.fillText('#' + t, x + 18, y + 10); x += w + 12;
    });
    y += 60;
  }
  ctx.font = F(500, 28); ctx.fillStyle = mute;
  const d = new Date(it.createdAt);
  ctx.fillText(`Sổ Tay · tạo ngày ${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()}`, P, H - P - 30);
  const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
  const name = `${slugify(it.title || 'ghi-chu')}.png`;
  await shareOrDownload(blob, name, 'image/png', it.title || 'Ghi chú');
}
function roundRect(ctx, x, y, w, h, r) { ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); }
function slugify(s) { return String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase().slice(0, 50) || 'ghi-chu'; }

/* ---------- Xuất ra Markdown ---------- */
function itemToMarkdown(it) {
  const md = [];
  md.push(`# ${it.title || (it.type === 'reminder' ? 'Nhắc hẹn' : 'Ghi chú')}`, '');
  if (it.type === 'reminder') md.push(`**Thời gian:** ${fmtDue(it.due)}  `, `**Ưu tiên:** ${PRIORITY[it.priority]}  `, `**Lặp lại:** ${REPEAT[it.repeat]}  `, `**Trạng thái:** ${it.done ? 'Đã xong' : 'Chưa xong'}`, '');
  if (it.body) md.push(it.body, '');
  if (it.checklist && it.checklist.length) { it.checklist.forEach((c) => md.push(`- [${c.done ? 'x' : ' '}] ${c.text.replace(/\n/g, ' ')}`)); md.push(''); }
  if (it.tags && it.tags.length) md.push(it.tags.map((t) => '#' + t.replace(/\s+/g, '_')).join(' '), '');
  if (it.images && it.images.length) md.push(`_(${it.images.length} ảnh đính kèm – xem trong app)_`, '');
  const d = new Date(it.updatedAt);
  md.push('---', `_Xuất từ Sổ Tay · cập nhật ${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()} ${fmtClock(d)}_`);
  return md.join('\n');
}
async function exportMarkdown(it) {
  if (!it) return;
  if (it.private && !(await unlockPrivate())) return;
  const blob = new Blob([itemToMarkdown(it)], { type: 'text/markdown;charset=utf-8' });
  await shareOrDownload(blob, `${slugify(it.title || 'ghi-chu')}.md`, 'text/markdown', it.title || 'Ghi chú', true);
}
/** Trên app đã cài ở điện thoại: mở menu chia sẻ; còn lại: tải file về */
async function shareOrDownload(blob, name, type, title, preferDownload = false) {
  try { if (await nativeShareFile(blob, name, title)) return; } catch (e) { console.warn(e); }
  const file = new File([blob], name, { type });
  const mobile = matchMedia('(pointer: coarse)').matches;
  try {
    if (!preferDownload && mobile && navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title }); return;
    }
  } catch (e) { if (e && e.name === 'AbortError') return; }
  try {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    toast(`Đã tải về ${name}`);
  } catch (e) { toast('Không tải được file trên trình duyệt này'); }
}

/* =========================================================
   11e. BẢN APK (Capacitor): thông báo Android báo cả khi tắt app, chia sẻ & lưu file
   Các hàm này chỉ chạy khi app được đóng gói thành APK; trên web chúng tự bỏ qua.
   ========================================================= */
const NativeApp = {
  plugins() {
    const C = window.Capacitor;
    return C && typeof C.isNativePlatform === 'function' && C.isNativePlatform() ? (C.Plugins || {}) : null;
  },
  ln() { const P = this.plugins(); return P && P.LocalNotifications ? P.LocalNotifications : null; },
  notifState: { ok: null, text: 'Chưa cấp quyền thông báo Android.' },
};
/** id thông báo Android phải là số nguyên → băm id chuỗi của mục */
function nativeNotifId(id) { let h = 7; for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) | 0; return (Math.abs(h) % 2000000000) + 1; }
async function nativeRequestPermission(ask = false) {
  const ln = NativeApp.ln(); if (!ln) return false;
  try {
    let p = await ln.checkPermissions();
    if (p.display !== 'granted' && ask) p = await ln.requestPermissions();
    const ok = p.display === 'granted';
    NativeApp.notifState = ok ? { ok: true, text: '✓ Dùng thông báo Android – báo cả khi đã tắt app' }
      : p.display === 'denied' ? { ok: false, text: 'Thông báo bị chặn. Vào Cài đặt Android → Ứng dụng → Sổ Tay → Thông báo → Cho phép.' }
      : { ok: null, text: 'Chưa cấp quyền thông báo Android.' };
    return ok;
  } catch (e) { console.warn(e); return false; }
}
/** Đặt (hoặc huỷ) lịch thông báo Android cho một nhắc hẹn */
async function nativeSchedule(it) {
  const ln = NativeApp.ln(); if (!ln || !it) return;
  const nid = nativeNotifId(it.id);
  try {
    await ln.cancel({ notifications: [{ id: nid }] });
    if (it.type !== 'reminder' || it.status !== 'active' || it.done || !it.due) return;
    const at = parseLocal(it.due);
    if (!at || at <= new Date()) return;
    const hidden = it.private && state.settings.pinEnabled;
    await ln.schedule({ notifications: [{
      id: nid,
      title: `⏰ ${hidden ? 'Nhắc hẹn riêng tư' : (it.title || 'Nhắc hẹn')}`,
      body: [fmtDue(it.due), hidden ? '' : it.body].filter(Boolean).join(' · ') || 'Đến giờ hẹn',
      schedule: { at, allowWhileIdle: true },
      extra: { id: it.id },
      actionTypeId: 'SOTAY_REM',
    }] });
  } catch (e) { console.warn('Không đặt được thông báo Android', e); }
}
async function nativeCancel(id) {
  const ln = NativeApp.ln(); if (!ln) return;
  try { await ln.cancel({ notifications: [{ id: nativeNotifId(id) }] }); } catch (e) { /* bỏ qua */ }
}
/** Khởi động bản APK: xin quyền, đăng ký nút trên thông báo, đặt lại toàn bộ lịch */
async function nativeInit() {
  const ln = NativeApp.ln(); if (!ln) return;
  await nativeRequestPermission(true);
  try {
    await ln.registerActionTypes({ types: [{ id: 'SOTAY_REM', actions: [
      { id: 'done', title: '✓ Hoàn thành' }, { id: 'snooze', title: `⏰ Hoãn ${state.settings.snoozeMin} phút` }] }] });
    ln.addListener('localNotificationActionPerformed', (ev) => {
      const id = ev && ev.notification && ev.notification.extra && ev.notification.extra.id;
      const a = ev.actionId === 'done' ? 'done' : ev.actionId === 'snooze' ? 'snooze' : 'open';
      if (id) handleNotifAction(a, id);
    });
    const pending = await ln.getPending();
    if (pending && pending.notifications && pending.notifications.length) await ln.cancel({ notifications: pending.notifications.map((n) => ({ id: n.id })) });
    for (const it of state.items) if (it.type === 'reminder') await nativeSchedule(it);
  } catch (e) { console.warn(e); }
  if (state.tab === 'more') render();
}
function blobToBase64(blob) {
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = rej; r.readAsDataURL(blob); });
}
/** Bản APK không tải file như trình duyệt → ghi vào bộ nhớ tạm rồi mở menu chia sẻ */
async function nativeShareFile(blob, name, title) {
  const P = NativeApp.plugins();
  if (!P || !P.Filesystem || !P.Share) return false;
  try {
    const r = await P.Filesystem.writeFile({ path: name, data: await blobToBase64(blob), directory: 'CACHE' });
    await P.Share.share({ title, url: r.uri, dialogTitle: title });
  } catch (e) { if (!/cancel/i.test(String(e && e.message))) { console.warn(e); toast('Không chia sẻ được file'); } }
  return true;
}

/* =========================================================
   12. SỰ KIỆN, SERVICE WORKER, KHỞI ĐỘNG
   ========================================================= */
/** Một bộ xử lý click cho toàn app (event delegation) */
function onGlobalClick(e) {
  if (Date.now() < suppressClickUntil) { e.preventDefault(); e.stopPropagation(); return; } // vừa vuốt xong
  const t = e.target.closest('[data-act],[data-chip],[data-set],[data-tab]');
  if (!t) return;
  if (t.dataset.tab) { switchTab(t.dataset.tab); return; }
  if (t.dataset.set && t.dataset.val !== undefined) { // nút chọn trong Cài đặt
    const k = t.dataset.set, raw = t.dataset.val;
    const v = ['fontScale', 'volume', 'snoozeMin', 'lockAfter', 'trashDays', 'backupRemind'].includes(k) ? Number(raw) : raw;
    setSetting(k, v);
    if (k === 'sound') { unlockAudio(); playChime(true, v); }
    return;
  }
  if (t.dataset.chip) {
    const k = t.dataset.chip;
    if (state.tab === 'notes') state.noteFilter = k;
    else if (state.tab === 'rem') state.remFilter = k;
    else if (state.tab === 'more') state.moreFilter = k;
    render(); window.scrollTo({ top: 0 }); return;
  }
  const id = t.dataset.id;
  switch (t.dataset.act) {
    case 'edit-quick': {
      const q = find(id); if (!q) return;
      state.padId = q.id; padEl().value = q.body; autosize(padEl()); updatePadButtons();
      setPadStatus('Đang sửa note đã lưu'); window.scrollTo({ top: 0, behavior: 'smooth' }); padEl().focus(); render(); break;
    }
    case 'to-note': e.stopPropagation(); quickToNote(id); break;
    case 'to-rem': e.stopPropagation(); quickToReminder(id); break;
    case 'share': e.stopPropagation(); shareItem(find(id)); break;
    case 'trash': e.stopPropagation(); trashItem(id); break;
    case 'open-note': openNote(id); break;
    case 'mini-check': {
      e.stopPropagation();
      const n = find(id); const c = n && n.checklist.find((x) => x.id === t.dataset.cid);
      if (c) { c.done = !c.done; vibrate(12); saveItem(n); }
      break;
    }
    case 'focus': e.stopPropagation(); startFocus(id); break;
    case 'open-rem': openReminderEditor(find(id)); break;
    case 'done': completeReminder(id); break;
    case 'snooze-menu': openSnoozeMenu(id); break;
    case 'show-overdue': state.remFilter = 'overdue'; state.remView = 'list'; updateViewButton(); render(); break;
    // Lịch tháng
    case 'cal-prev': calState.m--; if (calState.m < 0) { calState.m = 11; calState.y--; } render(); break;
    case 'cal-next': calState.m++; if (calState.m > 11) { calState.m = 0; calState.y++; } render(); break;
    case 'cal-today': { const n = new Date(); calState.y = n.getFullYear(); calState.m = n.getMonth(); calState.sel = dayKey(n); render(); break; }
    case 'cal-day': {
      calState.sel = t.dataset.day;
      const d = parseLocal(calState.sel + 'T00:00'); if (d && d.getMonth() !== calState.m) { calState.m = d.getMonth(); calState.y = d.getFullYear(); }
      render(); break;
    }
    case 'cal-add': {
      const d = parseLocal(calState.sel + 'T08:00'); const now = new Date();
      if (dayKey(d) === dayKey(now)) { d.setHours(now.getHours() + 1, 0, 0, 0); }
      openReminderEditor(null, { presetDue: toLocalISO(d) }); break;
    }
    // Tiện ích
    case 'ask-notif': requestNotif(); break;
    case 'test-notif': systemNotify(null, true).then((ok) => toast(ok ? 'Đã gửi thông báo thử' : 'Không gửi được thông báo')); break;
    case 'test-sound': unlockAudio(); playChime(true); vibrate([300, 120, 300]); break;
    case 'install':
      if (deferredInstall) { deferredInstall.prompt(); deferredInstall.userChoice.finally(() => { deferredInstall = null; render(); }); }
      break;
    case 'export': exportData(); break;
    case 'import': $('fileImport').click(); break;
    case 'unarchive': unarchiveItem(id); break;
    case 'restore': restoreItem(id); break;
    case 'purge':
      ask('Xoá vĩnh viễn mục này? Không thể hoàn tác.', [{ label: 'Huỷ', value: false, cls: 'ghost' }, { label: 'Xoá vĩnh viễn', value: true, cls: 'danger' }])
        .then((ok) => { if (ok) { vibrate([30, 40, 30]); purgeItem(id); } });
      break;
    case 'empty-trash': {
      const ids = state.items.filter((x) => x.status === 'trashed').map((x) => x.id);
      if (!ids.length) return;
      ask(`Xoá vĩnh viễn ${ids.length} mục trong thùng rác?`, [{ label: 'Huỷ', value: false, cls: 'ghost' }, { label: 'Dọn sạch', value: true, cls: 'danger' }])
        .then(async (ok) => {
          if (!ok) return;
          state.items = state.items.filter((x) => x.status !== 'trashed'); render();
          await dbDeleteMany(ids).catch(console.error); await addTombstones(ids); scheduleAutoSync();
          vibrate([30, 40, 30]); toast('Đã dọn sạch thùng rác');
        });
      break;
    }
    case 'load-samples': {
      const s = sampleItems(); state.items.push(...s); dbPutMany(s).catch(console.error); render(); toast(`Đã thêm ${s.length} mục mẫu`); break;
    }
    // Cài đặt
    case 'open-settings': switchTab('more'); state.moreFilter = 'settings'; render(); break;
    case 'avatar-cam': pickAvatarPhoto(true); break;
    case 'avatar-file': pickAvatarPhoto(false); break;
    case 'avatar-preset': setSetting('avatarType', 'preset', { rerender: false }); setSetting('avatarPreset', t.dataset.val); vibrate(10); toast(`Đã chọn ảnh “${AVATARS[t.dataset.val].name}”`); break;
    case 'avatar-clear': setSetting('avatarType', 'initial'); toast('Đã chuyển về chữ cái đầu tên'); break;
    case 'pin-toggle': togglePin(); break;
    case 'pin-change': changePin(); break;
    case 'lock-now': lockApp(); break;
    case 'toggle-vibrate': setSetting('vibrate', !state.settings.vibrate); if (state.settings.vibrate) vibrate(40); break;
    case 'toggle-quiet': setSetting('quietEnabled', !state.settings.quietEnabled); break;
    case 'toggle-autosync': setSetting('autoSync', !state.settings.autoSync); if (state.settings.autoSync) syncNow('both', { silent: true }); break;
    case 'sync-push': syncNow('push'); break;
    case 'sync-pull': syncNow('pull'); break;
    case 'copy-gas': navigator.clipboard.writeText(APPS_SCRIPT_CODE).then(() => toast('Đã sao chép mã Apps Script')).catch(() => toast('Không sao chép được – hãy chọn và copy thủ công')); break;
    case 'reset-settings': resetSettingsFlow(); break;
    case 'reset-app': resetAppFlow(); break;
  }
}

/** Gắn mọi sự kiện */
function bindEvents() {
  document.addEventListener('click', onGlobalClick, true);
  // Mở khoá âm thanh ngay lần chạm đầu tiên để chuông báo kêu được
  ['pointerdown', 'keydown'].forEach((ev) => document.addEventListener(ev, unlockAudio, { once: true, passive: true }));

  // Ô Note nhanh
  padEl().addEventListener('input', () => { autosize(padEl()); updatePadButtons(); setPadStatus('Đang lưu…'); savePad(); });
  $('padNew').addEventListener('click', () => { stopDictation(); resetPad(); render(); padEl().focus(); });
  $('padMic').addEventListener('click', () => toggleDictation(padEl(), $('padMic'), () => { updatePadButtons(); setPadStatus('Đang lưu…'); savePad(); }));
  const padConvert = (fn) => async () => {
    if (!padEl().value.trim()) return;
    stopDictation();
    // Đảm bảo nội dung vừa gõ đã được lưu trước khi chuyển
    let it = state.padId && find(state.padId);
    if (!it) { it = makeItem('quick'); state.padId = it.id; }
    it.body = padEl().value; await saveItem(it, { render: false });
    fn(it.id);
  };
  $('padToNote').addEventListener('click', padConvert(quickToNote));
  $('padToRem').addEventListener('click', padConvert(quickToReminder));

  // Tìm kiếm tức thì
  $('btnSearch').addEventListener('click', () => {
    const bar = $('searchBar'); bar.hidden = !bar.hidden;
    if (!bar.hidden) $('q').focus(); else if (state.query) { state.query = ''; $('q').value = ''; render(); }
  });
  $('q').addEventListener('input', debounce(() => { state.query = $('q').value; render(); }, 120));
  $('btnSearchClear').addEventListener('click', () => { $('q').value = ''; state.query = ''; $('searchBar').hidden = true; render(); });

  // Nút đổi kiểu xem: Ghi chú (lưới/danh sách) · Nhắc hẹn (danh sách/lịch tháng)
  $('btnView').addEventListener('click', () => {
    if (state.tab === 'rem') { state.remView = state.remView === 'cal' ? 'list' : 'cal'; updateViewButton(); render(); return; }
    setSetting('noteView', state.noteView === 'grid' ? 'list' : 'grid');
  });
  $('btnTheme').addEventListener('click', () => setSetting('theme', { auto: 'light', light: 'dark', dark: 'auto' }[state.settings.theme]));
  $('btnAccount').addEventListener('click', () => { switchTab('more'); state.moreFilter = 'settings'; render(); });
  const mq = matchMedia('(prefers-color-scheme: dark)');
  if (mq.addEventListener) mq.addEventListener('change', () => { if (state.settings.theme === 'auto') applySettings(); });

  // Nút + : hành động theo từng tab
  $('fab').addEventListener('click', () => {
    vibrate(10);
    if (state.tab === 'quick') { resetPad(); render(); window.scrollTo({ top: 0, behavior: 'smooth' }); padEl().focus(); }
    else if (state.tab === 'notes') openTemplatePicker();
    else if (state.tab === 'rem') openReminderEditor(null, state.remView === 'cal' ? { presetDue: (() => { const d = parseLocal(calState.sel + 'T08:00'); const n = new Date(); if (dayKey(d) === dayKey(n)) d.setHours(n.getHours() + 1, 0, 0, 0); return toLocalISO(d); })() } : {});
  });

  // Bottom sheet
  $('scrim').addEventListener('click', () => closeSheet());
  $('sheetClose').addEventListener('click', () => closeSheet());
  window.addEventListener('popstate', () => {
    if (!$('lightbox').hidden) { $('lightbox').hidden = true; return; }
    if (sheetOpen) closeSheet({ fromPop: true });
  });
  document.addEventListener('keydown', (e) => {
    if ($('lock').hidden === false) { // bàn phím máy tính trên màn khoá
      if (/^\d$/.test(e.key)) pinKey(e.key); else if (e.key === 'Backspace') pinKey('del'); else if (e.key === 'Escape') pinKey('cancel');
      return;
    }
    if (e.key === 'Escape' && !$('lightbox').hidden) { $('lightbox').hidden = true; return; }
    if (e.key === 'Escape' && sheetOpen && $('dialog').hidden) closeSheet();
  });
  setupSheetDrag();
  setupSwipe();

  // Màn khoá PIN
  $('keypad').addEventListener('click', (e) => { const b = e.target.closest('[data-k]'); if (b) pinKey(b.dataset.k); });
  $('lockForgot').addEventListener('click', () => pinFinish('__forgot__'));

  // Xem ảnh
  $('lightbox').addEventListener('click', () => { $('lightbox').hidden = true; });

  // Pomodoro
  $('focusPause').addEventListener('click', pauseFocus);
  $('focusReset').addEventListener('click', resetFocus);
  $('focusClose').addEventListener('click', closeFocus);
  $('focusDur').addEventListener('click', (e) => { const b = e.target.closest('[data-fmin]'); if (b) { focus.workMin = +b.dataset.fmin; setFocusPhase('work', focus.workMin); } });

  // Báo thức trong app
  $('alarm').addEventListener('click', (e) => { const b = e.target.closest('[data-alarm]'); if (b) handleAlarmButton(b.dataset.alarm); });

  // Ô nhập trong trang Cài đặt (tên, email, âm lượng, giờ yên lặng, đồng bộ)
  const saveText = debounce((k, v) => setSetting(k, v, { rerender: false }), 400);
  $('moreBody').addEventListener('input', (e) => {
    const k = e.target.dataset.set; if (!k) return;
    if (k === 'volume') { $('volOut').textContent = Math.round(e.target.value * 100) + '%'; saveText('volume', Number(e.target.value)); return; }
    saveText(k, e.target.value);
    if (k === 'name') { $('acctName').textContent = e.target.value || 'Chưa đặt tên'; state.settings.name = e.target.value; refreshAccountCard(); }
    if (k === 'email') { $('acctMail').textContent = e.target.value || 'Hồ sơ lưu trên máy này'; }
  });
  $('moreBody').addEventListener('change', (e) => {
    const k = e.target.dataset.set; if (!k) return;
    if (k === 'volume') { unlockAudio(); playChime(true); }
    if (k === 'name') { setSetting('name', e.target.value.trim(), { rerender: false }); toast(e.target.value.trim() ? 'Đã đổi tên ✓' : 'Đã xoá tên hiển thị'); }
    if (k === 'quietStart' || k === 'quietEnd' || k === 'syncMethod') setSetting(k, e.target.value);
  });

  // Nhập file sao lưu
  $('fileImport').addEventListener('change', (e) => { importFile(e.target.files[0]); e.target.value = ''; });

  // Rời app / quay lại: khoá PIN, kiểm tra giờ hẹn, đồng bộ
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); stopDictation(); return; }
    if (state.settings.pinEnabled && hiddenAt && Date.now() - hiddenAt >= state.settings.lockAfter * 60000) lockApp();
    else if (hiddenAt && Date.now() - hiddenAt > 60000) state.privateUnlocked = false;
    hiddenAt = null;
    checkDue(); tickFocus();
  });
  window.addEventListener('online', () => { if (state.settings.autoSync) syncNow('both', { silent: true }); });

  // Bắt sự kiện cài app (Android/Chrome)
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredInstall = e; if (state.tab === 'more') render(); });
  window.addEventListener('appinstalled', () => { deferredInstall = null; toast('Đã cài Sổ Tay lên máy ✓'); });
}

/** Đăng ký Service Worker để chạy offline + nhận nút bấm từ thông báo */
function registerSW() {
  if (!('serviceWorker' in navigator) || !/^https?:$/.test(location.protocol)) return;
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js').catch((e) => console.warn('Không đăng ký được Service Worker', e));
  navigator.serviceWorker.addEventListener('message', (e) => {
    if (e.data && e.data.type === 'notif-action') handleNotifAction(e.data.action, e.data.id);
  });
  // Có bản mới → mời tải lại
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController) toast('Đã có phiên bản mới', 'Tải lại', () => location.reload());
  });
}

/** Xử lý tham số trên địa chỉ: từ phím tắt app (?tab=) hoặc từ thông báo (?notif=&id=) */
function handleURLParams() {
  const p = new URLSearchParams(location.search);
  if (p.get('tab')) switchTab(p.get('tab'));
  if (p.get('new') === '1' && state.tab === 'rem') openReminderEditor(null);
  if (p.get('notif') && p.get('id')) handleNotifAction(p.get('notif'), p.get('id'));
  if (p.has('tab') || p.has('notif') || p.has('new') || p.has('source')) {
    try { history.replaceState(null, '', location.pathname); } catch (e) { /* bỏ qua */ }
  }
}

/** Khởi động app */
async function init() {
  state.settings = sanitizeSettings(Object.assign({}, DEFAULT_SETTINGS));
  bindEvents();
  try {
    db = await openDB();
    await loadSettings();
    state.items = (await dbAll() || []).map(normalizeItem).filter(Boolean);
    // Lần mở đầu tiên → tạo dữ liệu mẫu
    if (!(await metaGet('seeded'))) {
      const s = sampleItems();
      await dbPutMany(s); await metaSet('seeded', true); await metaSet('firstRun', Date.now());
      state.items.push(...s);
      setTimeout(() => toast('Đã tạo sẵn vài mục mẫu để bạn thử'), 600);
    }
    // Tự xoá hẳn các mục nằm trong thùng rác quá số ngày đã chọn
    const limit = state.settings.trashDays * 864e5;
    const old = state.items.filter((x) => x.status === 'trashed' && x.trashedAt && Date.now() - x.trashedAt > limit).map((x) => x.id);
    if (old.length) { await dbDeleteMany(old); await addTombstones(old); state.items = state.items.filter((x) => !old.includes(x.id)); }
    // Xin trình duyệt giữ dữ liệu lâu dài (không tự dọn khi máy đầy bộ nhớ)
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  } catch (e) {
    console.error(e);
    dbFailed = true;
    state.items = sampleItems();
    toast('Không mở được bộ nhớ máy – dữ liệu chỉ giữ tạm thời');
  }
  applySettings(); updateViewButton();
  if (state.settings.pinEnabled) lockApp(); else document.documentElement.removeAttribute('data-locked');

  let tab = state.settings.startTab;
  if (tab === 'last') { try { tab = localStorage.getItem('sotay-tab') || 'quick'; } catch (e) { tab = 'quick'; } }
  switchTab(tab);
  handleURLParams();
  registerSW();
  restoreFocus();
  checkDue();
  setInterval(checkDue, 15000); // kiểm tra giờ hẹn mỗi 15 giây
  checkBackupReminder();
  nativeInit();
  if (state.settings.autoSync) setTimeout(() => syncNow('both', { silent: true }), 2500);
}

document.addEventListener('DOMContentLoaded', init);

