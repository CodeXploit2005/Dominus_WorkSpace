// Renderer — tab strip, chuyển tab, phím tắt, khung terminal của tab.
window.FP = window.FP || {};

(function (FP) {
  const S = FP.S;
  const $ = id => document.getElementById(id);

  // ------------------------------------------------------------ render tab strip

  // Chấm trạng thái lấy từ FP.tabState (ui-core.js) — cùng nguồn với nhãn toolbar
  // nên chấm và nhãn không bao giờ nói hai chuyện khác nhau.
  function dotClass(tab) {
    // Tab Multi-agent: chấm theo trạng thái run (ui-multiagent.js), không có TUI.
    if (tab.kind === 'multiagent') return (FP.maDot && FP.maDot(tab)) || 'dot ok';
    const st = FP.tabState ? FP.tabState(tab) : null;
    if (!st) return 'dot ok';
    if (st.kind === 'booting' || st.kind === 'working') return 'dot work';
    if (st.kind === 'error') return 'dot err';
    if (st.kind === 'exited') return 'dot';
    return 'dot ok';
  }

  const isMa = t => !!t && t.kind === 'multiagent';
  FP.isMaTab = isMa;

  const modeOf = t => isMa(t) ? 'ma' : t?.mode === 'ask' ? 'ask' : 'workspace';
  const lastTab = {};
  let switching = false;


  function activeModeIsMa() {
    const active = FP.activeTab();
    return isMa(active);
  }

  function visibleTabs() {
    return (S.tabs || []).filter(t => modeOf(t) === modeOf(FP.activeTab()));
  }
  FP.visibleTabs = visibleTabs;

  function folderTail(p) {
    if (!p) return '';
    const parts = String(p).split(/[\\/]/).filter(Boolean);
    return parts[parts.length - 1] || p;
  }

  // Đặt tiêu đề tab thông minh, đánh số rõ ràng (Chat 1, Chat 2 / Đội hình 1, Đội hình 2)
  // hoặc tự lấy chủ đề câu hỏi đầu tiên — không còn 4–5 tab trùng chữ "Phiên mới".
  function displayTitleOf(tab, indexInGroup) {
    const raw = String(tab.title || '').trim();
    if (isMa(tab)) {
      if (raw && raw !== 'Multi-agent') return raw;
      const st = FP.maStateOf && FP.maStateOf(tab.id);
      const goal = (st && st.run && st.run.goal) || (st && st.lastRun && st.lastRun.goal) || '';
      if (goal.trim()) return goal.trim().replace(/\s+/g, ' ').slice(0, 34);
      return `Đội hình ${indexInGroup + 1}`;
    }
    if (raw && raw !== 'Phiên mới') return raw;
    const v = FP.view(tab.id);
    const firstUser = Array.isArray(v && v.messages)
      ? v.messages.find(m => m && m.role === 'user' && String(m.displayText || m.text || '').trim())
      : null;
    if (firstUser) {
      const clean = String(firstUser.displayText || firstUser.text || '').replace(/\s+/g, ' ').trim();
      if (clean && !clean.startsWith('#') && !clean.startsWith('<THINKING_RULE>')) {
        return clean.length > 32 ? clean.slice(0, 31) + '…' : clean;
      }
    }
    return `${tab.mode === "ask" ? "Hỏi đáp" : "Dự án"} ${indexInGroup + 1}`;
  }

  function syncWorkspaceSwitcher() {
    const cur = FP.activeTab();
    const mode = modeOf(cur);
    const maMode = mode === 'ma';
    const maTabs = S.tabs.filter(isMa);
    if (cur) lastTab[mode] = cur.id;
    if (document.body.dataset.space !== mode) {
      document.body.dataset.space = mode;
      if (mode === 'ask') {
        if (!$('graphPanel')?.hidden) FP.graphSetVisible?.(false);
        if (!$('termPanel')?.hidden) FP.toggleTermPanel?.(false);
      }
    }
    for (const b of document.querySelectorAll('#wsModeSwitch [data-ws]')) {
      const active = b.dataset.ws === mode;
      b.classList.toggle('on', active);
      b.setAttribute('role','tab');
      b.setAttribute('aria-selected', String(active));
      const count = b.querySelector('.ws-cnt');
      if (count) {
        const n = S.tabs.filter(t => modeOf(t) === b.dataset.ws).length;
        count.hidden = n <= 1;
        count.textContent = String(n);
      }
    }
    const maRunningAny = maTabs.some(t => FP.maRunning && FP.maRunning(t.id));
    const liveDot = $('wsMaLiveDot');
    if (liveDot) liveDot.hidden = !maRunningAny;

    const newBtn = $('newTab');
    if (newBtn) {
      newBtn.title = maMode
        ? 'Thêm Đội hình Multi-Agent mới (Ctrl+Shift+N)'
        : mode === 'ask' ? 'Hỏi đáp mới (Ctrl+T)' : 'Workspace mới (Ctrl+T)';
    }
  }

  FP.switchWorkspace = async function (mode) {
    if (switching) return;
    const cur = FP.activeTab();
    if (cur && modeOf(cur) === mode) {
      if (mode !== 'ma') $('input').focus();
      return;
    }
    switching = true;
    try {
      const group = S.tabs.filter(t => modeOf(t) === mode);
      const pick = group.find(t => t.id === lastTab[mode]) || group[0];
      if (pick) await FP.switchTab(pick.id);
      else if (mode === 'ma') await FP.maNewTab?.();
      else await window.freePi.createTab({mode, folder: cur?.folder || S.meta.folder});
    } finally { switching = false; }
  };

  FP.renderTabs = function () {
    // Tab MA đang xem trong panel terminal bị đóng ở nơi khác → dọn dải tab MA.
    if (FP.maTermTabId && FP.maTermClose) {
      const watching = FP.maTermTabId();
      if (watching && !S.tabs.some(t => t.id === watching)) {
        setTimeout(() => {
          if (FP.maTermTabId() === watching && !S.tabs.some(t => t.id === watching)) FP.maTermClose();
        }, 500);
      }
    }

    syncWorkspaceSwitcher();

    const el = $('tabs');
    const list = visibleTabs();
    const uniqueFolders = new Set(list.map(t => String(t.folder || '').toLowerCase()).filter(Boolean));
    const showFolderTag = uniqueFolders.size > 1;
    const CHAT_ICO = '<svg class="tab-kind-ico" viewBox="0 0 24 24" width="12.5" height="12.5" fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>';
    const MA_ICO = '<svg class="tab-kind-ico" viewBox="0 0 24 24" width="12.5" height="12.5" fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="6" cy="12" r="2.2"/><circle cx="18" cy="6" r="2.2"/><circle cx="18" cy="18" r="2.2"/><path d="m8.1 10.9 7.8-3.8"/><path d="m8.1 13.1 7.8 3.8"/></svg>';

    const html = list.map((t, idx) => {
      const v = FP.view(t.id);
      const dCls = dotClass(t);
      const working = dCls.includes('work');
      const errored = dCls.includes('err');
      const title = displayTitleOf(t, idx);
      const fTag = showFolderTag && t.folder ? `<span class="tab-fbadge">${FP.esc(folderTail(t.folder))}</span>` : '';
      const kbdHint = idx < 9 ? ` · Ctrl+${idx + 1}` : '';
      const tip = `${title} — ${t.folder || ''}${kbdHint}\nNhấp đúp để đổi tên · Chuột giữa đóng · Chuột phải mở menu`;
      const statusDot = (working || errored) ? `<span class="${dCls}"></span>` : '';
      return `<div class="tab ${t.id === S.activeId ? 'active' : ''}${isMa(t) ? ' ma' : ''}${working ? ' is-working' : ''}" data-id="${t.id}" data-kind="${t.kind || 'cli'}" draggable="true" title="${FP.esc(tip)}">
        ${statusDot}
        ${isMa(t) ? MA_ICO : CHAT_ICO}
        <span class="name">${FP.esc(title)}</span>
        ${fTag}
        ${v.unread ? '<span class="newdot"></span>' : ''}
        <span class="x" data-close="${t.id}" title="Đóng tab (Ctrl+W)">×</span>
      </div>`;
    }).join('');
    el.innerHTML = html;

    // Vẽ lại footer/toolbar theo tab đang xem.
    FP.updateToolbar();
  };

  // ------------------------------------------------------------ toolbar

  // Hiển thị gọn đường dẫn tương đối để dùng trong tooltip / danh sách phụ
  FP.shortPath = function (p) {
    if (!p) return '—';
    const raw = String(p).split(/[\\/]/).filter(Boolean);
    const cleaned = raw.filter(
      (seg, i) => !(i === 0 && /^[a-zA-Z]:$/.test(seg)) && !(i <= 1 && /^users$/i.test(seg))
    );
    const parts = cleaned.length ? cleaned : raw;
    if (parts.length <= 3) return parts.join(' / ');
    return '… / ' + parts.slice(-3).join(' / ');
  };

  FP.updateToolbar = function () {
    const tab = FP.activeTab();
    const v = FP.activeView();
    const maTab = isMa(tab);
    const folderEl = $('folder');
    if (folderEl) {
      const fullPath = tab && tab.folder ? String(tab.folder) : '';
      const segs = fullPath.split(/[\\/]/).filter(Boolean);
      const leaf = segs.length ? segs[segs.length - 1] : 'Chọn workspace';
      const parentSeg = segs.length > 1 ? segs[segs.length - 2] : '';
      if (fullPath) {
        folderEl.innerHTML = parentSeg
          ? `<b class="p-leaf">${FP.esc(leaf)}</b><span class="p-parent"> · ${FP.esc(parentSeg)}</span>`
          : `<b class="p-leaf">${FP.esc(leaf)}</b>`;
      } else {
        folderEl.innerHTML = '<b class="p-leaf">Chọn thư mục…</b>';
      }
      const crumbBtn = $('crumb');
      if (crumbBtn) {
        crumbBtn.title = fullPath
          ? `Workspace đang liên kết: ${fullPath}\n(Mọi tệp tạo/render chỉ lưu trong thư mục này — bấm để đổi)`
          : 'Bấm để chọn & liên kết thư mục làm việc (Workspace)';
      }
    }
    const rawModel = FP.displayModelRef
      ? FP.displayModelRef(v.model || (tab && tab.model) || '')
      : (v.model || (tab && tab.model) || '').replace(/^free-pi\//, '');
    $('modelName').textContent = maTab
      ? 'Multi-Agent'
      : (rawModel || 'Tự động');
    $('modelName').title = maTab ? 'Tab Multi-agent: mỗi agent có model riêng' : (v.model || (tab && tab.model) || 'Tự động chọn model');
    const visCount = visibleTabs().length;
    $('tabInfo').textContent = maTab ? `${visCount} đội hình` : `${visCount} phiên Chat`;
    // Nhãn Thinking/Effort phụ thuộc model của tab đang xem.
    if (!maTab && FP.renderThinkChip) FP.renderThinkChip();
    // Hiển thị dấu hiệu đang bật phong cách ngay trên nút Phong cách ở toolbar
    const jbBtn = $('jailbreak');
    if (jbBtn && !maTab) {
      const activeStyle = tab && tab.responseStyle && tab.responseStyle.name ? tab.responseStyle.name : '';
      jbBtn.classList.toggle('on', !!activeStyle);
      const txtEl = jbBtn.querySelector('.tb-txt');
      if (txtEl) txtEl.textContent = activeStyle || (tab?.styleMissing ? 'Thiếu mẫu' : 'Phong cách');
      jbBtn.title = activeStyle
        ? `Đang áp dụng phong cách: ${activeStyle} (bấm để đổi)`
        : tab?.styleMissing ? 'Không tìm thấy mẫu “' + tab.styleMissing + '”' : 'Tuỳ biến Phong cách trả lời';
    } else if (jbBtn) {
      jbBtn.classList.remove('on');
      jbBtn.querySelector('.tb-txt').textContent = 'Phong cách';
      jbBtn.title = 'Phong cách Multi-Agent';
    }
    FP.renderStateBadge();
    FP.renderKeyState();
    // Draft + trạng thái khung nhập thuộc về tab đang xem.
    const inputEl = $('input');
    if (!maTab && inputEl.value !== v.draft) inputEl.value = v.draft;
    if (!maTab) {
      FP.autoGrow();
      if (FP.renderAttachTray) FP.renderAttachTray();
      if (FP.updateSendBtnState) FP.updateSendBtnState();
    }
    if (FP.maApplyPanel) FP.maApplyPanel();
  };

  // ------------------------------------------------------------ chuyển tab

  FP.switchTab = async function (id) {
    if (!id || id === S.activeId) return;
    // Panel terminal đang xem agent của tab MA khác → đóng dải tab MA đi.
    const hadMaTerm = !!(FP.maTermTabId && FP.maTermTabId());
    if (FP.maTermClose) FP.maTermClose();
    // Tab Multi-agent: không có TUI nên đi đường riêng (ui-multiagent.js).
    const target = S.tabs.find(t => t.id === id);
    if (isMa(target)) { if (FP.maSwitchTo) await FP.maSwitchTo(id); return; }
    // Cất draft + scroll của tab cũ TRƯỚC khi await: main trả lời focusTab bằng
    // tabs:update, mà handler đó (adoptActive trong ui-app.js) đổi S.activeId trước
    // khi await xong ⇒ đọc S.activeId sau await là đọc NHẦM tab mới.
    const prevId = S.activeId;
    const prev = prevId ? FP.view(prevId) : null;
    const chatEl0 = $('chat');
    if (prev) {
      prev.draft = $('input').value;
      prev.scrollTop = chatEl0.scrollTop;
      prev.pinned = chatEl0.scrollHeight - prev.scrollTop - chatEl0.clientHeight < 130;
      prev.unread = false;
    }

    const res = await window.freePi.focusTab(id);
    S.activeId = id;
    const v = FP.view(id);
    v.unread = false;
    v.chatKey = '';          // buộc vẽ lại khung chat cho tab này
    v.paint = null;          // bỏ đường tắt "chỉ thay node cuối" của tab vừa rời
    FP.renderTabs();
    FP.renderChat();
    // Panel đồ thị đang mở ⇒ nạp đồ thị của tab MỚI (mỗi tab một đồ thị riêng;
    // không nạp lại thì panel hiện dữ liệu của tab vừa rời — sai tab).
    if (FP.graphRefresh && $('graphPanel') && !$('graphPanel').hidden) FP.graphRefresh();
    requestAnimationFrame(() => {
      const el = $('chat');
      el.scrollTop = v.pinned === false ? v.scrollTop || 0 : el.scrollHeight;
    });

    // Đồng bộ lại lịch sử từ main. Renderer chỉ nhận chat:update chứ không tự đọc
    // lại; nếu một nhịp pumpTab bị gộp/bỏ thì tab sẽ thiếu tin cũ khi quay lại
    // (triệu chứng: chỉ còn tin nhắn gần nhất). Đọc lại là rẻ và luôn đúng.
    window.freePi.messages(id).then(list => {
      if (!Array.isArray(list) || S.activeId !== id) return;
      if (list.length === v.messages.length) return;
      v.messages = list;
      v.chatKey = '';
      v.paint = null;
      FP.renderChat();
      requestAnimationFrame(() => {
        const el = $('chat');
        el.scrollTop = v.pinned === false ? v.scrollTop || 0 : el.scrollHeight;
      });
    }).catch(() => {});

    if (res && res.snap) {
      v.lines = res.snap.lines || v.lines;
      FP.applyScreen(id, res.snap.lines || [], false);
    }
    // Panel terminal đang mở trên tab MA → giờ vẽ lại theo tab cli vừa chuyển tới.
    if (hadMaTerm && !$('termPanel').hidden) {
      FP.resetTermPanel();
      FP.renderTermPanel(v.lines);
      window.freePi.snapshotTab(id).then(r => { if (r && r.snap) FP.renderTermPanel(r.snap.lines); });
    }
    $('input').focus();
  };

  // ---- Dock panel terminal bên phải khi xem tab Multi-agent (mục 5.1).
  // Độ rộng lưu ở settings (dùng chung mọi tab MA); panel thường vẫn nằm dưới như cũ.
  let termWidth = 420;

  function bodyEl() { return document.querySelector('main.body'); }

  FP.applyTermDock = function (on) {
    const b = bodyEl();
    if (!b) return;
    b.classList.toggle('split-term', !!on);
    const sp = $('termSplit');
    if (sp) sp.hidden = !on;
    if (on) b.style.setProperty('--term-w', `${termWidth}px`);
  };

  FP.setTermWidth = function (px) {
    termWidth = Math.max(280, Math.min(Math.round(px), Math.round(window.innerWidth * 0.7)));
    const b = bodyEl();
    if (b && b.classList.contains('split-term')) b.style.setProperty('--term-w', `${termWidth}px`);
  };

  FP.saveTermWidth = function () {
    if (window.freePi.setSettings) window.freePi.setSettings({ maTermWidth: termWidth }).catch(() => {});
  };

  // Kéo splitter (dùng chung cho: terminal phải, hai cột MA, chiều cao MindMap).
  function dragBar(el, onMove, onDone) {
    if (!el) return;
    el.addEventListener('mousedown', ev => {
      ev.preventDefault();
      const move = e => onMove(e);
      const up = () => {
        document.removeEventListener('mousemove', move);
        document.removeEventListener('mouseup', up);
        document.body.classList.remove('dragging-col');
        if (onDone) onDone();
      };
      document.body.classList.add('dragging-col');
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up);
    });
  }

  dragBar($('termSplit'), e => {
    const b = bodyEl();
    if (!b) return;
    const rect = b.getBoundingClientRect();
    FP.setTermWidth(rect.right - e.clientX);
  }, () => FP.saveTermWidth());

  window.freePi.getSettings && window.freePi.getSettings().then(r => {
    const w = r && r.settings && Number(r.settings.maTermWidth);
    if (Number.isFinite(w) && w >= 280) termWidth = w;
  }).catch(() => {});

  // ------------------------------------------------------------ áp màn hình TUI

  let lastTermKey = '';
  // Buộc vẽ lại (dùng khi đổi tab agent trong panel Multi-agent).
  FP.resetTermPanel = function () { lastTermKey = ''; };

  // Vẽ màn hình TUI / Nhật ký lượt vào khung terminal (chỉ tab đang xem mới có panel mở).
  FP.renderTermPanel = function (lines) {
    const panel = $('termPanel');
    if (panel.hidden) return;
    const el = $('termScreen');
    const rows = lines || [];
    const key = rows.map(l => l.text).join('\n');
    if (key === lastTermKey) return;
    lastTermKey = key;

    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    let end = rows.length;
    while (end > 0 && !(rows[end - 1].text || '').trim() && !(rows[end - 1].cells || []).length) end--;

    // Phát hiện trạng thái rỗng mặc định của tab API để vẽ thẻ hướng dẫn đẹp thay vì dòng chữ thô
    const isSinglePlaceholder = end === 1 && /^\(chưa có lượt nào|\(trống\)|\(chưa có sự kiện/i.test((rows[0].text || '').trim());
    if (end === 0 || isSinglePlaceholder) {
      el.innerHTML = `<div class="term-empty">
        <span class="te-ico"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 17 10 11 4 5"/><line x1="12" x2="20" y1="19" y2="19"/></svg></span>
        <div class="te-txt"><b>Chưa có nhật ký hoạt động</b><span>Các bước gọi công cụ, thông lượng token và cảnh báo lỗi sẽ được ghi trực tiếp tại đây khi bạn trò chuyện.</span></div>
      </div>`;
      return;
    }

    const formatPlainLog = raw => {
      const s = String(raw || '');
      const m = s.match(/^(\[\d{2}:\d{2}:\d{2}\])\s*(.*)$/);
      if (!m) return `<div class="t">${FP.esc(s)}</div>`;
      const ts = `<span class="log-ts">${FP.esc(m[1])}</span>`;
      const rest = m[2];
      let cls = '';
      if (/^[✗❌]|lỗi|error/i.test(rest)) cls = ' log-err';
      else if (/^[▶✓]/.test(rest)) cls = ' log-ok';
      else if (/^[⏳↻⏹]/.test(rest)) cls = ' log-warn';
      return `<div class="t${cls}">${ts} <span>${FP.esc(rest)}</span></div>`;
    };

    const html = rows.slice(0, end).map(line => {
      const cells = line.cells || [];
      if (!cells.length) return (line.text || '').trim() ? formatPlainLog(line.text) : '';
      let out = '';
      for (const c of cells) {
        if (!c.text) continue;
        let st = '';
        if (c.f) st += `color:${c.f};`;
        if (c.b) st += `background:${c.b};`;
        if (c.bold) st += 'font-weight:600;';
        if (c.dim) st += 'opacity:.65;';
        if (c.italic) st += 'font-style:italic;';
        if (c.under) st += 'text-decoration:underline;';
        out += st ? `<span style="${st}">${FP.esc(c.text)}</span>` : FP.esc(c.text);
      }
      return `<div class="t">${out}</div>`;
    }).join('');

    el.innerHTML = html || '<div class="term-empty"><div class="te-txt"><b>Nhật ký trống</b></div></div>';
    if (atBottom) el.scrollTop = el.scrollHeight;
  };

  // Nhận snapshot (đầy đủ khi là tab đang xem, hoặc bản nhẹ chỉ có text).
  FP.applyScreen = function (id, lines, light) {
    const v = FP.view(id);
    if (!lines || !lines.length) return;
    v.lines = lines;
    v.state = FP.detectState(lines);
    v.menuOpen = FP.detectMenu(lines);

    if (id === S.activeId) {
      // Số credits chuẩn lấy từ /me/stats (ui-models.js); đây chỉ là bản dự phòng
      // khi API không đọc được.
      const credits = FP.creditsText(lines);
      if (credits) S.meta.creditsTui = credits;
      if (FP.renderWallet) FP.renderWallet();
      FP.renderStateBadge();
      FP.renderKeyState();
      if (!light) FP.renderTermPanel(lines);
    }
    // Chấm trạng thái của tab có thể đổi theo trạng thái agent.
    if (S.tabs.length > 1) FP.paintDots();
  };

  // Chỉ cập nhật chấm trạng thái, không dựng lại cả tab strip (đỡ nháy).
  FP.paintDots = function () {
    const els = document.querySelectorAll('#tabs .tab');
    for (const el of els) {
      const tab = S.tabs.find(t => t.id === el.dataset.id);
      if (!tab) continue;
      const d = el.querySelector('.dot');
      if (d) d.className = dotClass(tab);
    }
  };

  // Chế độ gửi phím trực tiếp vào TUI cũ: tự ẩn trên tab API để thanh công cụ gọn & tránh khoá Enter.
  FP.renderKeyState = function () {
    const tab = FP.activeTab();
    const isApiOrMa = !tab || tab.api || isMa(tab);
    const on = !isApiOrMa && FP.keysToTui();
    const inputEl = $('input');
    const btn = $('keyMode');
    if (btn) {
      btn.hidden = isApiOrMa;
      btn.classList.toggle('on', on);
    }
    if (inputEl) {
      inputEl.classList.toggle('readonly', on);
      inputEl.readOnly = on;
      inputEl.placeholder = on
        ? 'Đang gửi phím trực tiếp vào terminal — ↑↓ chọn · Enter xác nhận · Esc huỷ · Ctrl+K để tắt'
        : tab?.mode === 'ask' ? 'Hỏi Dominus bất cứ điều gì…' : 'Mô tả công việc, gõ @ để chọn tệp dự án…';
    }
  };

  // ------------------------------------------------------------ sự kiện tab

  // Đóng tab an toàn (dùng chung cho nút ×, chuột giữa, Ctrl+W và menu chuột phải)
  async function requestCloseTab(id) {
    if (!id) return;
    const tab = S.tabs.find(t => t.id === id);
    if (!tab) return;
    if (isMa(tab)) {
      const running = FP.maRunning && FP.maRunning(id);
      if (running) {
        const ok = await FP.confirm({
          title: 'Đóng Đội hình Multi-Agent đang chạy?',
          message: 'Phiên điều phối Multi-Agent vẫn đang hoạt động. Bạn có muốn dừng toàn bộ Agent và đóng đội hình này không?',
          okText: 'Dừng & Đóng',
          cancelText: 'Giữ lại',
          tone: 'danger'
        });
        if (!ok) return;
      }
      if (FP.maTermClose) FP.maTermClose();
      window.freePi.maClose(id);
      return;
    }
    if (tab.status !== 'exited' && tab.status !== 'booting') {
      const v = FP.view(id);
      const hasHistory = Array.isArray(v && v.messages) && v.messages.length > 0;
      const isBusy = !!(tab.busy || (v && v.sending));
      if (hasHistory || isBusy) {
        const idx = Math.max(0, visibleTabs().findIndex(t => t.id === id));
        const shownName = displayTitleOf(tab, idx);
        const ok = await FP.confirm({
          title: isBusy ? `Đóng “${shownName}” đang chạy?` : `Đóng “${shownName}”?`,
          message: isBusy
            ? 'Dominus đang xử lý phản hồi ở phiên này. Lịch sử vẫn được lưu trong mục Phiên gần đây.'
            : 'Lịch sử hội thoại của phiên này vẫn được lưu an toàn trong mục Phiên gần đây.',
          okText: 'Đóng tab',
          okIcon: 'check',
          cancelText: 'Giữ lại',
          tone: isBusy ? 'danger' : 'primary'
        });
        if (!ok) return;
      }
    }
    window.freePi.closeTab(id);
  }
  FP.requestCloseTab = requestCloseTab;

  async function requestRenameTab(id) {
    const tab = S.tabs.find(t => t.id === id);
    if (!tab) return;
    const idx = Math.max(0, visibleTabs().findIndex(t => t.id === id));
    const currentName = (tab.title && tab.title !== 'Phiên mới' && tab.title !== 'Multi-agent')
      ? tab.title
      : displayTitleOf(tab, idx);
    const name = await FP.ask({
      title: isMa(tab) ? 'Đổi tên Đội hình Multi-Agent' : 'Đổi tên phiên Chat',
      label: 'Tên hiển thị trên thanh tab',
      value: currentName,
      ok: 'Lưu tên'
    });
    if (name == null || !name.trim()) return;
    const clean = name.trim();
    const r = isMa(tab)
      ? await window.freePi.maRename(tab.id, clean)
      : await window.freePi.renameTab(tab.id, clean);
    if (r && r.ok) FP.toast('Đã cập nhật tên tab', { tone: 'success' });
  }
  FP.requestRenameTab = requestRenameTab;

  function closeTabPops() {
    const p1 = $('newTabPop');
    const p2 = $('tabCtxPop');
    if (p1) p1.hidden = true;
    if (p2) p2.hidden = true;
  }

  $('tabs').addEventListener('click', async e => {
    const x = e.target.closest('[data-close]');
    if (x) {
      e.stopPropagation();
      await requestCloseTab(x.dataset.close);
      return;
    }
    const el = e.target.closest('.tab');
    if (el) FP.switchTab(el.dataset.id);
  });

  // Nhấp đúp vào tab để đổi tên nhanh (chuẩn VS Code / Arc / Figma)
  $('tabs').addEventListener('dblclick', e => {
    if (e.target.closest('[data-close]')) return;
    const el = e.target.closest('.tab');
    if (el) requestRenameTab(el.dataset.id);
  });

  // Nhấp chuột giữa (con lăn) đóng nhanh tab chuẩn trình duyệt
  $('tabs').addEventListener('auxclick', e => {
    if (e.button !== 1) return;
    const el = e.target.closest('.tab');
    if (el) {
      e.preventDefault();
      requestCloseTab(el.dataset.id);
    }
  });

  // Menu chuột phải trên tab
  let ctxTabId = null;
  $('tabs').addEventListener('contextmenu', e => {
    const el = e.target.closest('.tab');
    if (!el) return;
    e.preventDefault();
    closeTabPops();
    ctxTabId = el.dataset.id;
    const tab = S.tabs.find(t => t.id === ctxTabId);
    if (!tab) return;
    const ma = isMa(tab);
    const vis = visibleTabs();
    const pop = $('tabCtxPop');
    const list = $('tabCtxList');
    if (!pop || !list) return;

    const ICO_EDIT = '<svg viewBox="0 0 24 24" width="13.5" height="13.5" fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
    const ICO_DUP = '<svg viewBox="0 0 24 24" width="13.5" height="13.5" fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round"><rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>';
    const ICO_RELOAD = '<svg viewBox="0 0 24 24" width="13.5" height="13.5" fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/></svg>';
    const ICO_OTHERS = '<svg viewBox="0 0 24 24" width="13.5" height="13.5" fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round"><rect width="16" height="16" x="4" y="4" rx="2"/><path d="m9.5 9.5 5 5"/><path d="m14.5 9.5-5 5"/></svg>';
    const ICO_X = '<svg viewBox="0 0 24 24" width="13.5" height="13.5" fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';

    const rows = [
      `<div class="pop-row app-row" data-tctx="rename"><span class="m-ico">${ICO_EDIT}</span><span class="m-body"><span class="mid">Đổi tên tab…</span></span></div>`,
      `<div class="pop-row app-row" data-tctx="dup"><span class="m-ico">${ICO_DUP}</span><span class="m-body"><span class="mid">${ma ? 'Thêm đội hình cùng thư mục' : 'Nhân bản tab cùng thư mục'}</span></span></div>`
    ];
    if (!ma) {
      rows.push(`<div class="pop-row app-row" data-tctx="restart"><span class="m-ico">${ICO_RELOAD}</span><span class="m-body"><span class="mid">Khởi động lại phiên</span></span><kbd class="m-kbd">Ctrl+R</kbd></div>`);
    }
    if (vis.length > 1) {
      rows.push(`<div class="pop-row app-row" data-tctx="closeOthers"><span class="m-ico">${ICO_OTHERS}</span><span class="m-body"><span class="mid">Đóng các tab khác</span></span></div>`);
    }
    rows.push('<div class="app-menu-sep"></div>');
    rows.push(`<div class="pop-row app-row danger" data-tctx="close"><span class="m-ico">${ICO_X}</span><span class="m-body"><span class="mid">Đóng tab này</span></span><kbd class="m-kbd">Ctrl+W</kbd></div>`);

    list.innerHTML = rows.join('');
    pop.style.left = `${Math.min(window.innerWidth - 248, Math.max(8, e.clientX))}px`;
    pop.style.top = `${Math.max(40, e.clientY + 4)}px`;
    pop.style.right = 'auto';
    pop.hidden = false;
  });

  if ($('tabCtxList')) {
    $('tabCtxList').addEventListener('click', async e => {
      const row = e.target.closest('[data-tctx]');
      if (!row || !ctxTabId) return;
      const id = ctxTabId;
      const tab = S.tabs.find(t => t.id === id);
      closeTabPops();
      if (!tab) return;
      switch (row.dataset.tctx) {
        case 'rename': await requestRenameTab(id); return;
        case 'dup':
          if (isMa(tab)) { if (FP.maNewTab) await FP.maNewTab(); }
          else await window.freePi.createTab({ mode: tab.mode, folder: tab.folder });
          return;
        case 'restart': window.freePi.restartTab(id); return;
        case 'closeOthers': {
          const others = visibleTabs().filter(t => t.id !== id);
          for (const o of others) {
            if (isMa(o)) await window.freePi.maClose(o.id);
            else await window.freePi.closeTab(o.id);
          }
          return;
        }
        case 'close': await requestCloseTab(id); return;
      }
    });
  }

  // Bộ chuyển không gian [Chat | Multi-Agent] trên thanh tiêu đề
  if ($('wsModeChat')) $('wsModeChat').addEventListener('click', () => { closeTabPops(); FP.switchWorkspace('ask'); });
  $('askToWork').addEventListener('click', () => FP.switchWorkspace('workspace'));
  $('wsModeWork').addEventListener('click', () => { closeTabPops(); FP.switchWorkspace('workspace'); });
  if ($('wsModeMa')) $('wsModeMa').addEventListener('click', () => { closeTabPops(); FP.switchWorkspace('ma'); });

  // Nút [+] luôn tạo đúng loại tab của không gian hiện tại — không bao giờ trộn lẫn
  $('newTab').addEventListener('click', async () => {
    closeTabPops();
    if (activeModeIsMa()) {
      if (FP.maNewTab) await FP.maNewTab();
    } else {
      await window.freePi.createTab({ mode: FP.activeTab()?.mode, folder: (FP.activeTab() || {}).folder || S.meta.folder });
    }
    requestAnimationFrame(() => {
      const strip = $('tabs');
      if (strip) strip.scrollLeft = strip.scrollWidth;
    });
  });

  // Nút [▾] cạnh dấu [+]: mở menu tạo tab theo thư mục / phiên gần đây / chuyển không gian
  if ($('newTabMore')) {
    $('newTabMore').addEventListener('click', async e => {
      e.stopPropagation();
      const pop = $('newTabPop');
      const list = $('newTabList');
      if (!pop || !list) return;
      if (!pop.hidden) { pop.hidden = true; return; }
      if ($('tabCtxPop')) $('tabCtxPop').hidden = true;

      let folders = S.meta.recentFolders || [];
      try {
        const rf = await window.freePi.recentFolders();
        if (rf && Array.isArray(rf.folders)) folders = rf.folders;
      } catch {}
      const curFolder = (FP.activeTab() || {}).folder || S.meta.folder || '';
      const otherFolders = folders.filter(f => f && f !== curFolder).slice(0, 4);

      const ICO_CHAT = '<svg viewBox="0 0 24 24" width="13.5" height="13.5" fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>';
      const ICO_MA = '<svg viewBox="0 0 24 24" width="13.5" height="13.5" fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="12" r="2.3"/><circle cx="18" cy="6" r="2.3"/><circle cx="18" cy="18" r="2.3"/><path d="m8.1 10.9 7.8-3.8"/><path d="m8.1 13.1 7.8 3.8"/></svg>';
      const ICO_DIR = '<svg viewBox="0 0 24 24" width="13.5" height="13.5" fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>';
      const ICO_HIST = '<svg viewBox="0 0 24 24" width="13.5" height="13.5" fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/></svg>';

      const rows = [
        '<div class="app-menu-sec">Tạo mới nhanh</div>',
        `<div class="pop-row app-row" data-ntact="chat"><span class="m-ico">${ICO_CHAT}</span><span class="m-body"><span class="mid">Hỏi đáp mới</span><span class="m-sub">Trò chuyện không dùng công cụ dự án</span></span></div>`,
        `<div class="pop-row app-row" data-ntact="ma"><span class="m-ico">${ICO_MA}</span><span class="m-body"><span class="mid">Đội hình Multi-Agent mới</span><span class="m-sub">Leader · Worker · Tester phối hợp</span></span><kbd class="m-kbd">Ctrl+Shift+N</kbd></div>`,
        '<div class="app-menu-sep"></div>',
        `<div class="pop-row app-row" data-ntact="pickFolder"><span class="m-ico">${ICO_DIR}</span><span class="m-body"><span class="mid">Mở Workspace ở thư mục khác…</span></span></div>`,
        `<div class="pop-row app-row" data-ntact="sessions"><span class="m-ico">${ICO_HIST}</span><span class="m-body"><span class="mid">Khôi phục từ Phiên gần đây…</span></span><kbd class="m-kbd">Ctrl+B</kbd></div>`
      ];

      if (otherFolders.length) {
        rows.push('<div class="app-menu-sep"></div>');
        rows.push('<div class="app-menu-sec">Thư mục gần đây</div>');
        for (const f of otherFolders) {
          rows.push(`<div class="pop-row app-row" data-ntfolder="${FP.esc(f)}"><span class="m-ico">${ICO_DIR}</span><span class="m-body"><span class="mid">${FP.esc(folderTail(f))}</span><span class="m-sub">${FP.esc(FP.shortPath(f))}</span></span></div>`);
        }
      }

      list.innerHTML = rows.join('');
      const r = $('newTabMore').getBoundingClientRect();
      pop.style.left = `${Math.min(window.innerWidth - 280, Math.max(8, r.left - 8))}px`;
      pop.style.top = `${r.bottom + 6}px`;
      pop.style.right = 'auto';
      pop.hidden = false;
    });
  }

  if ($('newTabList')) {
    $('newTabList').addEventListener('click', async e => {
      const fRow = e.target.closest('[data-ntfolder]');
      if (fRow) {
        closeTabPops();
        await window.freePi.createTab({ folder: fRow.dataset.ntfolder });
        return;
      }
      const row = e.target.closest('[data-ntact]');
      if (!row) return;
      closeTabPops();
      switch (row.dataset.ntact) {
        case 'chat':
          await window.freePi.createTab({ mode: 'ask', folder: (FP.activeTab() || {}).folder || S.meta.folder });
          return;
        case 'ma':
          if (FP.maNewTab) await FP.maNewTab();
          return;
        case 'pickFolder': {
          const r = await window.freePi.chooseFolder();
          if (r && r.ok && r.folder) await window.freePi.createTab({ folder: r.folder });
          return;
        }
        case 'sessions':
          if (FP.toggleSessionsPanel) FP.toggleSessionsPanel(true);
          return;
      }
    });
  }

  document.addEventListener('click', e => {
    const p1 = $('newTabPop');
    const p2 = $('tabCtxPop');
    if (p1 && !p1.hidden && !p1.contains(e.target) && !($('newTabMore') && $('newTabMore').contains(e.target))) p1.hidden = true;
    if (p2 && !p2.hidden && !p2.contains(e.target)) p2.hidden = true;
  });

  // Giữ nút ẩn #newMaTab tương thích ngược
  const newMaBtn = $('newMaTab');
  if (newMaBtn) newMaBtn.addEventListener('click', () => {
    if (FP.maNewTab) FP.maNewTab();
  });

  // Kéo thả đổi thứ tự tab trong không gian hiện tại (không xáo trộn chéo loại tab).
  let dragId = null;
  $('tabs').addEventListener('dragstart', e => {
    const el = e.target.closest('.tab');
    if (!el) return;
    dragId = el.dataset.id;
    el.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
  });
  $('tabs').addEventListener('dragend', e => {
    const el = e.target.closest('.tab');
    if (el) el.classList.remove('dragging');
    dragId = null;
  });
  $('tabs').addEventListener('dragover', e => {
    if (!dragId) return;
    e.preventDefault();
    const over = e.target.closest('.tab');
    if (!over || over.dataset.id === dragId) return;
    const maMode = activeModeIsMa();
    const sameGroup = visibleTabs().map(t => t.id).filter(id => id !== dragId);
    const otherGroup = S.tabs.filter(t => modeOf(t) !== modeOf(FP.activeTab()));
    const at = sameGroup.indexOf(over.dataset.id);
    if (at < 0) return;
    sameGroup.splice(at + (e.clientX > over.getBoundingClientRect().left + over.offsetWidth / 2 ? 1 : 0), 0, dragId);
    const orderedGroup = sameGroup.map(id => S.tabs.find(t => t.id === id)).filter(Boolean);
    S.tabs = maMode ? [...otherGroup, ...orderedGroup] : [...orderedGroup, ...otherGroup];
    FP.renderTabs();
  });
  $('tabs').addEventListener('drop', e => {
    if (!dragId) return;
    e.preventDefault();
    window.freePi.reorderTabs(S.tabs.map(t => t.id));
    dragId = null;
  });

  // ------------------------------------------------------------ phím tắt

  // Phím tắt Ctrl+1..9 và Ctrl+Tab đi theo đúng các tab đang hiển thị của không gian hiện tại
  FP.tabByIndex = n => visibleTabs()[n - 1];

  document.addEventListener('keydown', e => {
    const mod = e.ctrlKey || e.metaKey;
    if (!mod) return;

    // Ctrl+Tab / Ctrl+Shift+Tab trong không gian hiện tại
    if (e.key === 'Tab') {
      e.preventDefault();
      const vis = visibleTabs();
      const i = vis.findIndex(t => t.id === S.activeId);
      const n = vis.length;
      if (n < 2) return;
      const next = (i + (e.shiftKey ? -1 : 1) + n) % n;
      FP.switchTab(vis[next].id);
      return;
    }
    if (e.key >= '1' && e.key <= '9') {
      const t = FP.tabByIndex(Number(e.key));
      if (t) { e.preventDefault(); FP.switchTab(t.id); }
      return;
    }
    const k = e.key.toLowerCase();
    if (k === 't' && !e.shiftKey) {
      e.preventDefault();
      if (activeModeIsMa()) {
        if (FP.maNewTab) FP.maNewTab();
      } else {
        window.freePi.createTab({ mode: FP.activeTab()?.mode, folder: (FP.activeTab() || {}).folder || S.meta.folder });
      }
      return;
    }
    if (k === 'w') {
      e.preventDefault();
      if (S.activeId) requestCloseTab(S.activeId);
      return;
    }
    if (k === 'r') {
      e.preventDefault();
      const tab = S.tabs.find(t => t.id === S.activeId);
      if (isMa(tab)) return;          // tab MA không có phiên TUI để khởi động lại
      window.freePi.restartTab(S.activeId);
      return;
    }
    if (k === 'n' && e.shiftKey) {
      e.preventDefault();
      if (FP.maNewTab) FP.maNewTab();
      return;
    }
    if (k === 'b') {
      e.preventDefault();
      FP.toggleSessionsPanel();
      return;
    }
    if (e.key === '`') {
      e.preventDefault();
      FP.toggleTermPanel();
      return;
    }
    if (k === 'm' && e.shiftKey) {
      e.preventDefault();
      FP.openModelMenu();
      return;
    }
    // Ctrl+Shift+T: xoay vòng mức suy nghĩ (Shift+Tab của pi).
    if (k === 't' && e.shiftKey) {
      e.preventDefault();
      if (FP.cycleThinking) FP.cycleThinking();
      return;
    }
  });

  // ------------------------------------------------------------ terminal

  FP.toggleTermPanel = function (force) {
    const panel = $('termPanel');
    const open = force === undefined ? panel.hidden : force;
    panel.hidden = !open;
    $('showTerm').classList.toggle('on', open);
    // Hai panel dùng chung một cột phải ⇒ mở nhật ký thì thu đồ thị lại (một chiều).
    // KHÔNG tự mở đồ thị khi mở nhật ký: nút ◈ là nút của đồ thị, nút ▣ của nhật ký.
    if (open && FP.graphSetVisible) FP.graphSetVisible(false);
    if (!open) { FP.applyTermDock && FP.applyTermDock(false); FP.maTermClose && FP.maTermClose(); return; }
    lastTermKey = '';
    const at = FP.activeTab && FP.activeTab();
    // Tab API (chế độ chat mới) không còn màn hình TUI: khung này là NHẬT KÝ LƯỢT
    // (bước, tool, token, lỗi). Nói rõ để người dùng không tưởng nó hỏng.
    FP.applyTermMode(at);
    // C1: tab Multi-agent KHÔNG có trong TabManager → phải đi đường riêng, nếu không
    // snapshotTab sẽ trả về màn hình của tab cli đang xem (nội dung nhầm tab).
    if (at && at.kind === 'multiagent' && FP.maTermOpen) { FP.maTermOpen(at.id); return; }
    FP.applyTermDock && FP.applyTermDock(false);
    FP.maTermClose && FP.maTermClose();
    const v = FP.activeView();
    FP.renderTermPanel(v.lines);
    window.freePi.snapshotTab(S.activeId).then(r => {
      if (r && r.snap) FP.renderTermPanel(r.snap.lines);
    });
  };

  // Đổi nhãn khung terminal theo chế độ của tab: CLI = màn hình TUI (chỉ đọc),
  // API = nhật ký lượt. Không có tab API thì giữ nguyên như cũ.
  FP.applyTermMode = function (tab) {
    const note = $('termNote');
    const btn = $('showTerm');
    const isApi = !!(tab && tab.api);
    if (note) note.textContent = isApi
      ? 'nhật ký lượt: bước · tool · token · lỗi (chỉ đọc)'
      : 'chỉ đọc · gõ lệnh ở khung nhập bên dưới';
    if (btn) btn.title = isApi
      ? 'Nhật ký lượt của tab API (Ctrl+`)'
      : 'Màn hình terminal của tab (Ctrl+`)';
    const pop = $('termPopout');
    if (pop) pop.textContent = isApi ? '← Nhật ký' : '← Terminal';
  };

  $('showTerm').addEventListener('click', () => FP.toggleTermPanel());
  // 2.7.7: không còn cửa sổ Terminal riêng — nút này chỉ thu gọn panel nhật ký.
  $('termPopout').addEventListener('click', () => {
    FP.toggleTermPanel(false);
    $('input').focus();
  });

  // ------------------------------------------------------------ nút toolbar

  $('restart').addEventListener('click', () => {
    window.freePi.restartTab(S.activeId);
    FP.setStatus('Đang khởi động lại tab…');
  });

  $('state').addEventListener('mousedown', e => e.preventDefault());
  $('state').addEventListener('click', e => e.preventDefault());

  $('keyMode').addEventListener('click', () => {
    const v = FP.activeView();
    v.keyMode = !v.keyMode;
    FP.renderKeyState();
    $('input').focus();
  });
})(window.FP);
