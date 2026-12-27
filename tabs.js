// tabs.js — quản lý TAB THƯỜNG. Từ 2.7.7 chỉ còn một đường: tab API (agent/agent-tab.js).
//
// Lịch sử: trước đây file này chứa `class Tab` — một phiên free-pi-cli trong PTY, phải
// quét màn hình TUI để biết trạng thái, gõ phím để gửi tin, ghim file session để không
// lẫn phiên. Cả lớp lỗi đó (ui-blocked, not_delivered, picker /model chen ngang,
// model_mismatch, tranh file session) biến mất khi app gọi thẳng API, nên toàn bộ phần
// TUI + PTY đã được xoá ở Pha D của PLAN-doc-lap.md.
//
// Còn lại: TabManager (vòng đời tab, phát sự kiện xuống renderer) và cách chọn model
// mặc định cho tab mới.
const cli = require('./cli');

// Khung giãn cách giữa các lần đẩy trạng thái tab xuống renderer (gộp nhiều thay đổi
// liên tiếp thành một lần vẽ).
const FLUSH_MS = 80;

// Model mặc định cho tab API — cùng thứ tự ưu tiên như pi/CLI:
//   1. `default-model.json` trong agent home (người dùng đã chọn trước đây);
//   2. `apiModel` trong settings của app;
//   3. không có JWT FreePi ⇒ model đầu tiên của provider tự thêm;
//   4. Particle-1.
function settingsForApiModel() {
  try {
    const j = require('./agent/home').readJson('default-model.json').data;
    const p = String((j && j.provider) || 'free-pi');
    const m = String((j && j.model) || (j && j.modelId) || '');
    if (m) return m.includes('/') ? m : `${p}/${m}`;
  } catch {}
  try {
    const s = require('./settings').readSettings();
    const m = String(s.apiModel || '').trim();
    if (m) return m;
  } catch {}
  try {
    const { readToken } = require('./freepi-catalog');
    if (!readToken()) {
      const first = firstProviderModel();
      if (first) return first;
    }
  } catch {}
  return 'free-pi/particle';
}

// Model đầu tiên của provider tự thêm đầu tiên (dùng khi không có tài khoản FreePi).
function firstProviderModel() {
  try {
    const { providers } = require('./models').listProviders();
    for (const p of providers) {
      if (p.id === 'free-pi' || p.id === 'particle') continue;
      const m = (p.models || [])[0];
      const id = m && (typeof m === 'string' ? m : m.id);
      if (id) return `${p.id}/${id}`;
    }
  } catch {}
  return '';
}

class TabManager {
  // `livePids`: giữ cho main.js khỏi phải sửa — chế độ API không sinh process con nào.
  static livePids = new Set();

  constructor({ send, onTabExit, graphBase }) {
    this.send = send || (() => {});
    this.onTabExit = onTabExit || null;
    // Thư mục gốc chứa đồ thị tri thức: <userData>/graphs. Mỗi tab một thư mục con
    // ⇒ tab A không bao giờ đọc/ghi đồ thị của tab B.
    this.graphBase = graphBase || '';
    // hook xác nhận tool: (tab, {name,input}) → Promise<boolean>
    this.approveHook = null;
    this.tabs = new Map();
    this.order = [];
    this.activeId = null;
    this.dirty = new Set();
    this.flushTimer = null;
    this.pollTimer = null;
    // Chỉ còn một chế độ. Giữ setChatMode để settings cũ (chatMode:'cli') không làm
    // app hỏng: mọi giá trị đều quy về 'api'.
    this._chatMode = 'api';
  }

  setChatMode(mode) {
    this._chatMode = 'api';
    return this._chatMode;
  }

  chatMode() { return 'api'; }

  // Tab THẬT (không phải summary) — nơi gọi cần gọi method trên tab, vd
  // setUltimateRetry. list() chỉ trả summary cho renderer.
  instances() {
    return this.order.map(id => this.tabs.get(id)).filter(Boolean);
  }
  list() {
    return this.instances().map(t => t.summary());
  }

  get(id) { return this.tabs.get(id) || null; }

  active() { return this.get(this.activeId); }

  emitTabs() {
    this.send('tabs:update', { tabs: this.list(), activeId: this.activeId });
  }

  create({ folder, resumeId = null, title = '', activate = true, mode = 'workspace' } = {}) {
    const { AgentTab } = require('./agent/agent-tab');
    // freeFamilies: người dùng thêm được họ model miễn phí mới (xem agent/model-guard.js).
    // ultimateRetry: tự gửi lại khi lỗi tạm thời (bật/tắt ở menu app).
    let freeFamilies = [];
    let ultimateRetry = false;
    let retryMax = 5;
    try {
      const s = require('./settings').readSettings();
      if (Array.isArray(s.freeFamilies)) freeFamilies = s.freeFamilies;
      ultimateRetry = s.ultimateRetry === true;
      // -1 = gửi lại vô hạn (người dùng tự đặt trong menu Ultimate Retry).
      const rm = Math.trunc(Number(s.ultimateRetryMax));
      if (Number.isFinite(rm) && rm !== 0) retryMax = rm < 0 ? -1 : Math.max(1, rm);
    } catch {}
    const tab = new AgentTab({
      mode,
      folder,
      resumeId,
      title,
      model: settingsForApiModel(),
      freeFamilies,
      ultimateRetry,
      retryMax,
      // Hỏi trước khi chạy tool có thể phá dữ liệu — main.js đăng ký hook này.
      approve: this.approveHook ? (req) => this.approveHook(tab, req) : null
    });

    tab.launchedAt = Date.now();
    // Đồ thị tri thức RIÊNG của tab này (không dùng chung với tab nào khác).
    if (this.graphBase) {
      tab.graphDir = require('node:path').join(this.graphBase, String(tab.id));
    }
    tab.onDirty = t => this.markDirty(t);
    // Gateway tự đổi model ⇒ báo renderer mở banner "tạm dừng" trong khung chat.
    tab.onSwap = t => {
      this.send('chat:swap', {
        id: t.id,
        swap: {
          served: t.swap.served, declared: t.swap.declared,
          billable: t.swap.billable, at: t.swap.at
        },
        text: require('./agent/model-guard').swapMessage(t.swap)
      });
      this.emitTabs();
    };
    // Tool graph_* vừa đọc vài node ⇒ panel đồ thị sáng chúng lên (chỉ là hiệu ứng).
    tab.onUi = ev => {
      if (ev && ev.type === 'graph-highlight') {
        this.send('graph:highlight', { id: tab.id, nodes: ev.nodes || [] });
      }
    };
    tab.onExit = (t, code) => {
      if (this.tabs.get(t.id) !== t) return;
      this.send('tab:exit', { id: t.id, code, error: t.errorText });
      if (t.status === 'ready') t.status = 'exited';
      this.emitTabs();
      if (this.onTabExit) { try { this.onTabExit(t, code); } catch {} }
    };

    this.tabs.set(tab.id, tab);
    this.order.push(tab.id);
    if (activate) this.activeId = tab.id;
    tab.start();
    if (tab.mode === 'workspace' && this.syncWorkspaceStyle) {
      tab.refreshStyle = () => this.syncWorkspaceStyle(tab);
      tab.refreshStyle();
    }
    this.send('tab:ready', { id: tab.id });
    this.emitTabs();
    return tab;
  }

  // Giữ tên cũ (main.js gọi createExclusive khi khôi phục tab). Tab API không cần
  // ghim file session nên chỉ tạo rồi trả về; vẫn `async` để chỗ gọi xếp hàng được.
  async createExclusive(opts = {}) {
    return this.create(opts);
  }

  close(id) {
    const tab = this.tabs.get(id);
    if (!tab) return false;
    tab.stop();
    this.tabs.delete(id);
    this.order = this.order.filter(x => x !== id);
    this.dirty.delete(id);
    if (this.activeId === id) this.activeId = this.order.find(k => this.get(k)?.mode === tab.mode) || this.order[0] || null;
    this.emitTabs();
    return true;
  }

  focus(id) {
    const tab = this.tabs.get(id);
    if (!tab) return null;
    this.activeId = id;
    tab.lastUsedAt = Date.now();
    const snap = tab.snapshot();
    this.emitTabs();
    return snap;
  }

  reorder(ids) {
    const keep = ids.filter(id => this.tabs.has(id));
    for (const id of this.order) if (!keep.includes(id)) keep.push(id);
    this.order = keep;
    this.emitTabs();
  }

  rename(id, title) {
    const tab = this.tabs.get(id);
    if (!tab) return false;
    tab.title = String(title || '').slice(0, 80);
    this.emitTabs();
    return true;
  }

  // Khởi động lại tab: `fresh` = bỏ lịch sử, tạo phiên mới.
  restart(id, { fresh = false } = {}) {
    const tab = this.get(id);
    if (!tab) return false;
    const resumeId = fresh ? null : tab.sessionId;
    if (fresh) { tab.messages = []; tab.title = ''; }
    tab.start({ resumeId });
    this.emitTabs();
    return true;
  }

  // Gộp nhiều lần đổi trạng thái trong FLUSH_MS thành một lần đẩy xuống renderer.
  markDirty(tab) {
    this.dirty.add(tab.id);
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      const ids = [...this.dirty];
      this.dirty.clear();
      for (const id of ids) this.pumpTab(this.tabs.get(id));
    }, FLUSH_MS);
    if (this.flushTimer.unref) this.flushTimer.unref();
  }

  pumpTab(tab) {
    if (!tab) return;
    const grew = tab.pollSession();
    if (grew) this.send('chat:update', { id: tab.id, messages: tab.messages, model: tab.model, title: tab.title });

    // Y1 — cờ `busy` đổi thì phải đẩy tabs:update, nếu không renderer không biết tab
    // đang chạy để hiện/ẩn nút "Dừng lượt". `pollSession` đã tăng _msgVersion lúc
    // busy đổi (xem AgentTab._turn) nên pumpTab được gọi ở đúng nhịp đó.
    if (typeof tab.isBusy === 'function') {
      const nowBusy = tab.isBusy();
      if (nowBusy !== tab._busySent) {
        tab._busySent = nowBusy;
        this.emitTabs();
      }
    }

    if (tab.id === this.activeId) {
      const snap = tab.snapshot(false);
      tab.lastSnapshot = snap;
      if (snap) this.send('screen:update', { id: tab.id, snap });
    }
  }

  // Vòng quét định kỳ: tab API không cần (mọi thay đổi đi qua onDirty), nhưng giữ để
  // trạng thái tab và số token vẫn được làm mới khi có gì đó bị bỏ sót.
  startPolling() {
    if (this.pollTimer) return;
    this.pollTimer = setInterval(() => {
      for (const id of this.order) this.pumpTab(this.tabs.get(id));
    }, 2400);
    if (this.pollTimer.unref) this.pollTimer.unref();
  }

  stopAll() {
    if (this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = null; }
    if (this.flushTimer) { clearTimeout(this.flushTimer); this.flushTimer = null; }
    for (const tab of this.tabs.values()) {
      try { tab.stop(); } catch (err) { cli.log('tab: lỗi khi dừng', String((err && err.message) || err)); }
    }
    this.tabs.clear();
    this.order = [];
    this.activeId = null;
  }
}

// `stopAll` dùng ở before-quit/will-quit của main.js — nhưng ở đó gọi `manager.stopAll()`
// rồi `manager.stopAll()` lần nữa; hàm phải an toàn khi gọi nhiều lần (ở trên đã vậy).

module.exports = { TabManager, settingsForApiModel, firstProviderModel };
