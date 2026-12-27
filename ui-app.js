// Renderer — khởi động, khung nhập, menu app, panel phiên gần đây, cầu nối sự kiện.
window.FP = window.FP || {};

(function (FP) {
  const S = FP.S;
  const $ = id => document.getElementById(id);

  // Dominus luôn mở toàn quyền cục bộ cho mọi model và công cụ.
  function applyLicenseUI() {
    $('modelChip').style.display = '';
    $('modelChip').title = 'Chọn model (Ctrl+Shift+M)';
  }
  FP.applyLicenseUI = applyLicenseUI;

  // Đã gỡ bỏ hoàn toàn popup quảng cáo mời nhận token lúc mở app.
  FP.openPromo = function () {};
  FP.closePromo = function () {};

  // ------------------------------------------------------------ khởi động

  async function boot() {
    const info = await window.freePi.init();
    if (!info) return;
    S.tabs = info.tabs || [];
    // Tab Multi-agent main trả riêng (kind:'multiagent'); gộp vào cùng dải tab.
    if (Array.isArray(info.maTabs) && info.maTabs.length) S.tabs = [...S.tabs, ...info.maTabs];
    S.activeId = info.activeId || (S.tabs[0] && S.tabs[0].id) || null;
    S.meta = {
      folder: info.folder, recentFolders: info.recentFolders || [],
      providers: info.providers, modelsFile: info.modelsFile, logFile: info.logFile,
      cli: info.cli || {}, settings: info.settings || {},
      license: info.license || { licensed: true }, jailbreakDir: info.jailbreakDir || ''
    };
    applyLicenseUI();
    $('modelsFile').textContent = info.modelsFile || '';
    FP.renderTabs();
    FP.renderChat();
    if (FP.applyTermMode) FP.applyTermMode(FP.activeTab());
    FP.updateStatusFromTabs();
    // Số dư token của endpoint tự thêm (Fosta /usage) — hiện ở footer, làm mới định kỳ.
    // Nhịp lấy từ settings.walletRefreshSec (mặc định 60s) và đặt lại được khi người dùng
    // đổi trong hộp thoại Giao diện — không phải setInterval cố định như trước.
    if (FP.refreshUsage) FP.refreshUsage();
    if (FP.initTheme) await FP.initTheme();
    if (typeof FP.bindGenUiEvents === 'function') FP.bindGenUiEvents($('chat'));
    const list = await window.freePi.messages(S.activeId);
    if (Array.isArray(list)) {
      FP.view(S.activeId).messages = list;
      FP.renderChat();
    }
    if (typeof FP.syncMorphWorkspace === 'function') FP.syncMorphWorkspace();
    $('input').focus();

    // Ghi nhớ người dùng đang bám đáy hay đang xem ở giữa: lúc pi trả lời, khung chat
    // chỉ tự cuộn xuống khi đang ở đáy, còn không thì giữ nguyên chỗ đang xem.
    $('chat').addEventListener('scroll', () => {
      const el = $('chat');
      const v = FP.view(S.activeId);
      if (!v) return;
      v.scrollTop = el.scrollTop;
      v.pinned = el.scrollHeight - el.scrollTop - el.clientHeight < 130;
      // Cuộn sát lên đầu thì nạp thêm một đợt tin cũ (cửa sổ trượt).
      if (el.scrollTop < 60 && FP.chatMore) FP.chatMore();
    });

    // Xử lý click uỷ quyền trong khung Chat: tải thêm tin cũ, sao chép code, thẻ gợi ý nhanh, phóng to ảnh
    $('chat').addEventListener('click', e => {
      if (e.target && e.target.id === 'chatMore' && FP.chatMore) { FP.chatMore(); return; }

      const copyBtn = e.target.closest('[data-copy-code]');
      if (copyBtn) {
        const card = copyBtn.closest('.code-card');
        const codeEl = card && card.querySelector('pre.code code');
        if (codeEl && navigator.clipboard) {
          navigator.clipboard.writeText(codeEl.textContent || '').then(() => {
            const span = copyBtn.querySelector('span');
            if (span) span.textContent = 'Đã chép ✓';
            copyBtn.classList.add('copied');
            setTimeout(() => {
              if (span) span.textContent = 'Sao chép';
              copyBtn.classList.remove('copied');
            }, 1600);
          }).catch(() => {});
        }
        return;
      }

      const copyMsgBtn = e.target.closest('[data-copy-msg]');
      if (copyMsgBtn) {
        const msgEl = copyMsgBtn.closest('.msg.assistant');
        const bodyEl = msgEl && msgEl.querySelector('.body-txt');
        if (bodyEl && navigator.clipboard) {
          navigator.clipboard.writeText(bodyEl.innerText || '').then(() => {
            const span = copyMsgBtn.querySelector('span');
            if (span) span.textContent = 'Đã chép ✓';
            copyMsgBtn.classList.add('copied');
            setTimeout(() => {
              if (span) span.textContent = 'Sao chép';
              copyMsgBtn.classList.remove('copied');
            }, 1600);
          }).catch(() => {});
        }
        return;
      }

      const quickBtn = e.target.closest('[data-quick-prompt]');
      if (quickBtn) {
        const inp = $('input');
        inp.value = quickBtn.dataset.quickPrompt || '';
        FP.activeView().draft = inp.value;
        FP.autoGrow();
        updateSendBtnState();
        inp.focus();
        inp.setSelectionRange(inp.value.length, inp.value.length);
        return;
      }

      const actBtn = e.target.closest('[data-quick-action="attach"]');
      if (actBtn) {
        const b = $('btnAttachFile');
        if (b) b.click();
        return;
      }

      const heroAct = e.target.closest('[data-hero-act]');
      if (heroAct) {
        e.stopPropagation();
        switch (heroAct.dataset.heroAct) {
          case 'workspace': FP.switchWorkspace('workspace'); return;
          case 'folder': if ($('crumb')) $('crumb').click(); return;
          case 'model': if ($('modelChip')) $('modelChip').click(); return;
          case 'sessions': if (FP.toggleSessionsPanel) FP.toggleSessionsPanel(true); return;
          case 'ma': if (FP.switchWorkspace) FP.switchWorkspace('ma'); else if (FP.maNewTab) FP.maNewTab(); return;
          case 'studio': if (FP.openTheme) FP.openTheme('studio'); return;
          case 'genui': if (FP.injectGenUiDemo) FP.injectGenUiDemo(); return;
        }
      }

      const zoomBtn = e.target.closest('[data-zoom-img]');
      if (zoomBtn) {
        openLightbox(zoomBtn.dataset.zoomImg);
      }
    });
  }

  // ------------------------------------------------------------ đồng bộ tab

  // Khi main tạo/đóng/đổi tab, đồng bộ state renderer mà không gọi IPC lại.
  function adoptActive(id) {
    if (id === S.activeId) return;
    if (mention.open) closeMention(false);
    const prev = S.activeId ? FP.view(S.activeId) : null;
    if (prev) { prev.draft = $('input').value; prev.scrollTop = $('chat').scrollTop; }
    S.activeId = id;
    const v = id ? FP.view(id) : null;
    if (v) v.unread = false;
    FP.view(id).chatKey = '';
    // Đổi tab thì khung terminal đổi nghĩa theo: CLI = màn hình TUI, API = nhật ký lượt.
    if (FP.applyTermMode) FP.applyTermMode(FP.activeTab());
    FP.renderTabs();
    FP.renderChat();
    if (typeof FP.renderStopTurn === 'function') FP.renderStopTurn();   // Y1: nút theo tab mới
    if (typeof FP.syncMorphWorkspace === 'function') FP.syncMorphWorkspace();
  }

  window.freePi.onTabs(payload => {
    if (!payload) return;
    S.tabs = payload.tabs || [];
    adoptActive(payload.activeId);
    // Lượt mới bắt đầu (busy = true) ⇒ lỗi của lượt trước hết hiệu lực, nếu không
    // chấm tab cứ đỏ mãi dù agent đang chạy bình thường.
    for (const t of S.tabs) if (t.busy) FP.view(t.id).turnError = null;
    // Tab đang xem có thể vừa bị đóng.
    if (!S.tabs.some(t => t.id === S.activeId)) {
      S.activeId = S.tabs[0] ? S.tabs[0].id : null;
      FP.renderTabs();
      FP.renderChat();
    } else {
      FP.renderTabs();
      FP.renderChat();
    }
    FP.updateStatusFromTabs();
    if (typeof FP.renderStopTurn === 'function') FP.renderStopTurn();   // Y1: cờ busy đổi
    if (typeof FP.syncMorphWorkspace === 'function') FP.syncMorphWorkspace();
  });

  window.freePi.onChat(({ id, messages, model, title }) => {
    const v = FP.view(id);
    const prevLen = v.messages.length;
    v.messages = messages || [];
    if (model) v.model = model;
    if (title) v.title = title;
    const tab = S.tabs.find(t => t.id === id);
    if (tab) { tab.model = v.model || tab.model; if (title) tab.title = title; }

    // Renderer KHÔNG có cơ chế "dirty": đây là nơi duy nhất biết mảng messages đổi
    // (kể cả khi chỉ mới thêm tin NGƯỜI DÙNG — nội dung của tin đó không đổi sau đó,
    // nên chữ ký msgSig không đổi và renderChat nhìn thì `key` không đổi ⇒ bỏ qua vẽ).
    // Buộc vẽ lại bằng cách xoá chatKey khi mảng CÓ TIN MỚI.
    if (messages && messages.length > prevLen) v.chatKey = '';

    if (id === S.activeId) {
      FP.renderChat();
      FP.updateToolbar();
      if (typeof FP.renderStopTurn === 'function') FP.renderStopTurn();   // Y1: theo busy
    } else {
      v.unread = true;
      FP.renderTabs();
    }
  });

  window.freePi.onScreen(({ id, snap }) => {
    if (!snap) return;
    FP.applyScreen(id, snap.lines, false);
  });

  window.freePi.onScreenLight(({ id, lines }) => {
    FP.applyScreen(id, lines, true);
  });

  window.freePi.onTabReady(({ id }) => {
    const tab = S.tabs.find(t => t.id === id);
    if (tab) tab.status = 'ready';
    const v = FP.view(id);
    v.booting = false;
    if (id === S.activeId) {
      FP.renderChat();
      FP.setStatus('Dominus đang hoạt động');
    }
    FP.renderTabs();
    FP.updateToolbar();
  });

  window.freePi.onTabExit(({ id, code, error }) => {
    const tab = S.tabs.find(t => t.id === id);
    if (tab) { tab.status = 'exited'; tab.exitCode = code; }
    const v = FP.view(id);
    v.exitCode = code;
    if (id === S.activeId) {
      FP.setStatus(error ? `Dominus gặp sự cố: ${error}` : `Dominus đã kết thúc (mã ${code}) — bấm ↻ để khởi động lại`);
      FP.renderChat();
    }
    FP.renderTabs();
    FP.updateToolbar();
  });

  FP.updateStatusFromTabs = function () {
    const tab = FP.activeTab();
    if (!tab) { FP.setStatus('Chưa có tab'); return; }
    if (tab.status === 'booting') FP.setStatus('Đang khởi động Dominus…');
    else if (tab.status === 'exited') FP.setStatus(`Dominus đã kết thúc (mã ${tab.exitCode ?? '?'}) — bấm ↻ để khởi động lại`);
    else if (tab.status === 'error') FP.setStatus('Dominus báo lỗi — mở Nhật ký hoặc gui.log');
    else FP.setStatus('Dominus đang hoạt động');
  };

  // ------------------------------------------------------------ đính kèm Tệp / Ảnh / @File & khung nhập

  function openLightbox(url) {
    const dlg = $('imgPreviewModal');
    const img = $('imgPreviewTarget');
    if (!dlg || !img || !url) return;
    img.src = url;
    dlg.hidden = false;
  }
  function closeLightbox() {
    const dlg = $('imgPreviewModal');
    if (dlg) dlg.hidden = true;
  }
  if ($('imgPreviewClose')) $('imgPreviewClose').addEventListener('click', closeLightbox);
  if ($('imgPreviewModal')) $('imgPreviewModal').addEventListener('click', e => {
    if (e.target === $('imgPreviewModal')) closeLightbox();
  });

  function activeAttachments() {
    const v = FP.activeView();
    if (!Array.isArray(v.attachments)) v.attachments = [];
    return v.attachments;
  }

  function updateSendBtnState() {
    const btn = $('sendBtn');
    if (!btn) return;
    const hasTxt = !!(($('input') && $('input').value) || '').trim();
    const hasAtt = activeAttachments().length > 0;
    btn.classList.toggle('ready', hasTxt || hasAtt);
  }
  FP.updateSendBtnState = updateSendBtnState;

  function renderAttachTray() {
    const tray = $('attachTray');
    if (!tray) return;
    const list = activeAttachments();
    const imgCount = list.filter(a => a && a.kind === 'image').length;
    const imgBtn = $('btnAttachImg');
    if (imgBtn) {
      let badge = imgBtn.querySelector('.c-badge');
      if (imgCount > 0) {
        if (!badge) {
          badge = document.createElement('span');
          badge.className = 'c-badge';
          imgBtn.appendChild(badge);
        }
        badge.textContent = String(imgCount);
      } else if (badge) {
        badge.remove();
      }
    }
    if (!list.length) {
      tray.hidden = true;
      tray.innerHTML = '';
      updateSendBtnState();
      return;
    }
    tray.hidden = false;
    const imgs = [];
    const files = [];
    list.forEach((a, idx) => {
      if (a && a.kind === 'image' && a.dataUrl) imgs.push({ a, idx });
      else files.push({ a, idx });
    });

    let html = '';
    if (imgs.length) {
      html += '<div class="at-img-strip">';
      html += imgs.map(({ a, idx }) => `
        <div class="at-img-card" data-idx="${idx}" title="${FP.esc(a.name || 'Xem ảnh lớn')}">
          <img class="at-img-preview" src="${FP.esc(a.dataUrl)}" alt="${FP.esc(a.name || '')}" data-preview="${FP.esc(a.dataUrl)}">
          <button type="button" class="at-img-rm" data-rm="${idx}" title="Gỡ ảnh này">×</button>
        </div>`).join('');
      if (list.length < 24) {
        html += `<button type="button" class="at-img-add" data-add-more-img="1" title="Chọn thêm nhiều hình ảnh (giữ Ctrl / Shift)">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="M12 5v14"/></svg>
          <span>Thêm ảnh</span>
        </button>`;
      }
      html += '</div>';
    }
    if (files.length) {
      html += '<div class="at-file-strip">' + files.map(({ a, idx }) => {
        const sz = a.size && FP.fmtBytes ? `<span class="at-sz">${FP.esc(FP.fmtBytes(a.size))}</span>` : '';
        return `<div class="at-chip" data-idx="${idx}" title="${FP.esc(a.path || a.rel || a.name || '')}">
          <span class="at-ico"><svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/></svg></span>
          <div class="at-meta"><span class="at-nm">${FP.esc(a.rel || a.name || 'tệp')}</span>${sz}</div>
          <button type="button" class="at-rm" data-rm="${idx}" title="Gỡ đính kèm">×</button>
        </div>`;
      }).join('') + '</div>';
    }
    tray.innerHTML = html;
    updateSendBtnState();
  }
  FP.renderAttachTray = renderAttachTray;

  if ($('attachTray')) {
    $('attachTray').addEventListener('click', async e => {
      const rm = e.target.closest('[data-rm]');
      if (rm) {
        const i = Number(rm.dataset.rm);
        const list = activeAttachments();
        if (i >= 0 && i < list.length) {
          list.splice(i, 1);
          renderAttachTray();
        }
        return;
      }
      const addMore = e.target.closest('[data-add-more-img]');
      if (addMore && window.freePi.pickChatFiles) {
        const r = await window.freePi.pickChatFiles({ id: S.activeId, mode: 'image' });
        if (r && r.ok && r.items) pushAttachmentItems(r.items);
        if ($('input')) $('input').focus();
        return;
      }
      const prev = e.target.closest('[data-preview]');
      if (prev) openLightbox(prev.dataset.preview);
    });
  }

  function pushAttachmentItems(items) {
    if (!Array.isArray(items) || !items.length) return;
    const list = activeAttachments();
    let added = 0;
    for (const it of items) {
      if (!it) continue;
      if (it.ok === false) { FP.toast(it.error || `Không đọc được ${it.name || 'tệp'}`, { tone: 'error' }); continue; }
      if (list.length >= 24) { FP.toast('Tối đa 24 tệp / hình ảnh trong một lượt gửi', { tone: 'warn' }); break; }
      const dup = it.path && list.some(x => x.path && x.path === it.path);
      if (!dup) { list.push(it); added++; }
    }
    if (added) {
      renderAttachTray();
      if (typeof FP.renderStopTurn === 'function') FP.renderStopTurn();
      if ($('input')) $('input').focus();
    }
  }

  if ($('btnAttachFile')) {
    $('btnAttachFile').addEventListener('click', async () => {
      if (!window.freePi.pickChatFiles) return;
      const r = await window.freePi.pickChatFiles({ id: S.activeId, mode: 'all' });
      if (r && r.ok && r.items) pushAttachmentItems(r.items);
      $('input').focus();
    });
  }
  if ($('btnAttachImg')) {
    $('btnAttachImg').addEventListener('click', async () => {
      if (!window.freePi.pickChatFiles) return;
      const r = await window.freePi.pickChatFiles({ id: S.activeId, mode: 'image' });
      if (r && r.ok && r.items) pushAttachmentItems(r.items);
      $('input').focus();
    });
  }
  if ($('sendBtn')) $('sendBtn').addEventListener('click', () => submit());
  if ($('termCloseBtn')) $('termCloseBtn').addEventListener('click', () => {
    if (FP.toggleTermPanel) FP.toggleTermPanel(false);
    else $('termPanel').hidden = true;
  });

  // --- Popup @Ngữ cảnh (chọn nhanh file trong dự án kiểu Cursor)
  const mention = { open: false, files: [], filtered: [], idx: 0, fromAtTyped: false };

  function closeMention(focusInput = true) {
    mention.open = false;
    mention.fromAtTyped = false;
    const pop = $('mentionPop');
    if (pop) pop.hidden = true;
    if (focusInput && $('input')) $('input').focus();
  }

  function renderMentionList() {
    const el = $('mentionList');
    if (!el) return;
    const q = (($('mentionSearch') && $('mentionSearch').value) || '').trim().toLowerCase();
    mention.filtered = (q
      ? mention.files.filter(f => f.rel.toLowerCase().includes(q) || f.name.toLowerCase().includes(q))
      : mention.files
    ).slice(0, 40);
    if (mention.idx >= mention.filtered.length) mention.idx = 0;

    if (!mention.filtered.length) {
      el.innerHTML = '<div class="mention-empty">Không tìm thấy tệp phù hợp trong thư mục tab này.</div>';
      return;
    }
    el.innerHTML = mention.filtered.map((f, i) => `
      <button type="button" class="mention-row${i === mention.idx ? ' sel' : ''}" data-midx="${i}">
        <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/></svg>
        <span class="m-nm">${FP.esc(f.name)}</span>
        <span class="m-rel">${FP.esc(f.rel)}</span>
      </button>
    `).join('');
  }

  async function openMention(fromAtTyped = false) {
    if (FP.activeTab()?.mode === 'ask') return;
    const pop = $('mentionPop');
    if (!pop || !window.freePi.workspaceFiles) return;
    mention.open = true;
    mention.fromAtTyped = fromAtTyped;
    mention.idx = 0;
    pop.hidden = false;
    if ($('mentionSearch')) $('mentionSearch').value = '';
    $('mentionList').innerHTML = '<div class="mention-empty">Đang quét tệp dự án…</div>';
    if ($('mentionSearch')) $('mentionSearch').focus();
    const r = await window.freePi.workspaceFiles(S.activeId);
    mention.files = (r && r.ok && Array.isArray(r.files)) ? r.files : [];
    renderMentionList();
  }

  async function pickMentionAt(index) {
    const f = mention.filtered[index];
    if (!f) return;
    const wasAt = mention.fromAtTyped;
    closeMention(true);
    if (wasAt) {
      const inp = $('input');
      const pos = inp.selectionStart || inp.value.length;
      if (pos > 0 && inp.value[pos - 1] === '@') {
        inp.value = inp.value.slice(0, pos - 1) + inp.value.slice(pos);
        FP.activeView().draft = inp.value;
      }
    }
    if (window.freePi.readDroppedPaths) {
      const r = await window.freePi.readDroppedPaths([f.path]);
      if (r && r.ok && r.items) pushAttachmentItems(r.items);
    }
  }

  if ($('btnMentionFile')) {
    $('btnMentionFile').addEventListener('click', () => {
      if (mention.open) closeMention(true);
      else openMention(false);
    });
  }
  if ($('mentionSearch')) {
    $('mentionSearch').addEventListener('input', () => { mention.idx = 0; renderMentionList(); });
    $('mentionSearch').addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMention(true); }
      else if (e.key === 'ArrowDown') {
        e.preventDefault();
        mention.idx = Math.min(Math.max(0, mention.filtered.length - 1), mention.idx + 1);
        renderMentionList();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        mention.idx = Math.max(0, mention.idx - 1);
        renderMentionList();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        pickMentionAt(mention.idx);
      }
    });
  }
  if ($('mentionList')) {
    $('mentionList').addEventListener('click', e => {
      const row = e.target.closest('[data-midx]');
      if (row) pickMentionAt(Number(row.dataset.midx));
    });
  }
  document.addEventListener('mousedown', e => {
    if (mention.open && $('mentionPop') && !$('mentionPop').contains(e.target) && !($('btnMentionFile') && $('btnMentionFile').contains(e.target))) {
      closeMention(false);
    }
  });

  // --- Kéo & Thả tệp / hình ảnh trực tiếp vào cửa sổ Chat
  (function wireDragDrop() {
    const host = $('bodyMain');
    const ov = $('dropOverlay');
    if (!host || !ov) return;
    let depth = 0;
    host.addEventListener('dragenter', e => {
      const tab = FP.activeTab && FP.activeTab();
      if (tab && tab.kind === 'multiagent') return;
      if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
      e.preventDefault();
      depth++;
      ov.hidden = false;
    });
    host.addEventListener('dragover', e => {
      if (!ov.hidden) e.preventDefault();
    });
    host.addEventListener('dragleave', () => {
      depth = Math.max(0, depth - 1);
      if (depth === 0) ov.hidden = true;
    });
    host.addEventListener('drop', async e => {
      depth = 0;
      ov.hidden = true;
      const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
      if (!files.length) return;
      e.preventDefault();
      const paths = files.map(f => f.path).filter(Boolean);
      if (paths.length && window.freePi.readDroppedPaths) {
        const r = await window.freePi.readDroppedPaths(paths);
        if (r && r.ok && r.items) { pushAttachmentItems(r.items); return; }
      }
      // Fallback qua FileReader trên trình duyệt (hỗ trợ kéo thả tối đa 24 ảnh/tệp)
      for (const f of files.slice(0, 24)) {
        if (f.type && f.type.startsWith('image/')) {
          const dataUrl = await new Promise(res => {
            const rd = new FileReader();
            rd.onload = () => res(String(rd.result || ''));
            rd.onerror = () => res('');
            rd.readAsDataURL(f);
          });
          if (dataUrl) pushAttachmentItems([{ ok: true, kind: 'image', name: f.name || 'image.png', size: f.size, dataUrl }]);
        } else if (f.size <= 48 * 1024) {
          const content = await f.text().catch(() => '');
          pushAttachmentItems([{ ok: true, kind: 'file', name: f.name, rel: f.name, size: f.size, content }]);
        }
      }
    });
  })();

  async function submit() {
    const inputEl = $('input');
    const text = inputEl.value;
    const atts = activeAttachments().slice();
    if ((!text.trim() && !atts.length) || !S.activeId) return;

    // Lệnh cục bộ thông minh (`/ui <mô tả giao diện>`, `/ui-demo`) chạy tức thì 0 độ trễ, 0 tốn token
    if (!atts.length && typeof FP.handleLocalChatCommand === 'function' && FP.handleLocalChatCommand(text)) {
      const vLocal = FP.activeView();
      if (vLocal) vLocal.draft = '';
      inputEl.value = '';
      FP.autoGrow();
      updateSendBtnState();
      inputEl.focus();
      return;
    }

    const id = S.activeId;
    const v = FP.activeView();
    v.pendingSend = { text, attachments: atts, at: Date.now(), baseCount: (v.messages || []).length };
    v.delivery = '';
    v.deliveryDone = '';
    v.queuedNote = '';
    v.sending = true;
    v.turnError = null;
    v.pinned = true;
    v.draft = '';
    v.attachments = [];
    inputEl.value = '';
    renderAttachTray();
    FP.autoGrow();
    if (typeof FP.paintDots === 'function') FP.paintDots();
    FP.renderStateBadge();
    if (typeof FP.renderStopTurn === 'function') FP.renderStopTurn();
    FP.renderChat();
    inputEl.focus();
    try {
      const res = await window.freePi.submit(text, id, atts);
      if (res?.ok && v.pendingSend?.text === text) {
        v.queuedNote = res.queued ? 'Tin nhắn mới đã xếp vào hàng đợi — sẽ tự chạy ngay sau lượt hiện tại.' : '';
        if (id === S.activeId) {
          FP.renderStopTurn();
          FP.renderChat();
        }
      }
      if (res && res.ok === false) {
        v.sending = false;
        v.queuedNote = '';
        v.attachments = atts;
        if (id === S.activeId) renderAttachTray();
        if (typeof FP.renderStopTurn === 'function') FP.renderStopTurn();
        FP.sendFailed({ id, text, reason: res.reason, error: res.error });
        if (id === S.activeId) FP.renderChat();
      }
    } catch (err) {
      v.sending = false;
      v.queuedNote = '';
      v.attachments = atts;
      if (id === S.activeId) renderAttachTray();
      if (typeof FP.renderStopTurn === 'function') FP.renderStopTurn();
      FP.sendFailed({ id, text, reason: 'error', error: `Không gửi được tin nhắn: ${(err && err.message) || err}` });
      if (id === S.activeId) FP.renderChat();
    }
  }

  // Cho phép thẻ Generative UI (Choices / Checklist / Compare) gửi lựa chọn thẳng vào phiên Chat
  FP.sendQuickPrompt = function (promptText) {
    const inp = $('input');
    if (!inp || !promptText) return;
    inp.value = String(promptText);
    const v = FP.activeView();
    if (v) v.draft = inp.value;
    FP.autoGrow();
    updateSendBtnState();
    submit();
  };

  $('input').addEventListener('input', e => {
    const val = $('input').value;
    FP.activeView().draft = val;
    FP.autoGrow();
    updateSendBtnState();
    if (typeof FP.renderStopTurn === 'function') FP.renderStopTurn();
    // Gõ '@' ở đầu dòng hoặc ngay sau khoảng trắng → bật nhanh bảng chọn file dự án kiểu Cursor
    if (FP.activeTab()?.mode !== 'ask' && e && e.data === '@') {
      const pos = $('input').selectionStart || val.length;
      const prevChar = pos >= 2 ? val[pos - 2] : '';
      if (!prevChar || /\s/.test(prevChar)) openMention(true);
    }
  });

  // Bấm vào vùng trống trong thẻ Composer cũng tự đưa con trỏ về ô nhập để nhấn Enter gửi ngay
  if ($('composerCard')) {
    $('composerCard').addEventListener('click', e => {
      if (e.target && !e.target.closest('button, input, textarea, img')) $('input').focus();
    });
  }

  $('input').addEventListener('keydown', e => {
    if (FP.keysToTui()) {
      if (e.ctrlKey && (e.key === 'k' || e.key === 'K')) { e.preventDefault(); $('keyMode').click(); return; }
      const seq = FP.forwardKey(e);
      if (seq != null) { e.preventDefault(); e.stopPropagation(); window.freePi.write(seq, S.activeId); }
      return;
    }

    if (e.ctrlKey && (e.key === 'k' || e.key === 'K')) { e.preventDefault(); $('keyMode').click(); return; }
    if ((e.key === 'Enter' || e.code === 'NumpadEnter') && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && !e.isComposing) {
      e.preventDefault();
      submit();
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      if (!$('imgPreviewModal').hidden) { closeLightbox(); return; }
      if (mention.open) { closeMention(true); return; }
      if (!$('termPanel').hidden) { FP.toggleTermPanel(false); return; }
      window.freePi.write('\x1b', S.activeId);
      return;
    }
    if (e.ctrlKey && e.key === 'c') {
      if (String(window.getSelection() || '').length) return;
      e.preventDefault();
      window.freePi.write('\x03', S.activeId);
      return;
    }
    if (e.ctrlKey && e.key === 'l') { e.preventDefault(); window.freePi.write('\x0c', S.activeId); return; }
  });

  // Hỗ trợ Ctrl+V dán MỘT HOẶC NHIỀU ảnh chụp màn hình / tệp ảnh cùng lúc VÀ giữ xuống dòng khi dán code
  $('input').addEventListener('paste', async e => {
    const cb = e.clipboardData || window.clipboardData;
    const items = Array.from((cb && cb.items) || []);
    const imgFiles = items
      .filter(it => it.kind === 'file' && it.type && it.type.startsWith('image/'))
      .map(it => it.getAsFile())
      .filter(Boolean);
    if (!imgFiles.length && cb && cb.files && cb.files.length) {
      for (const f of Array.from(cb.files)) {
        if (f && f.type && f.type.startsWith('image/')) imgFiles.push(f);
      }
    }
    if (imgFiles.length) {
      e.preventDefault();
      const stamp = new Date().toLocaleTimeString('vi-VN', { hour12: false }).replace(/:/g, '');
      const packed = [];
      for (let i = 0; i < imgFiles.length; i++) {
        const file = imgFiles[i];
        const dataUrl = await new Promise(res => {
          const rd = new FileReader();
          rd.onload = () => res(String(rd.result || ''));
          rd.onerror = () => res('');
          rd.readAsDataURL(file);
        });
        if (dataUrl) {
          const baseName = file.name && file.name !== 'image.png'
            ? file.name
            : `screenshot-${stamp}${imgFiles.length > 1 ? `-${i + 1}` : ''}.png`;
          packed.push({ ok: true, kind: 'image', name: baseName, size: file.size || 0, dataUrl });
        }
      }
      if (packed.length) pushAttachmentItems(packed);
      return;
    }

    // Chỉ gộp dòng khi đang ở chế độ gửi phím trực tiếp vào TUI cũ
    if (!FP.keysToTui()) {
      setTimeout(() => { FP.activeView().draft = $('input').value; FP.autoGrow(); updateSendBtnState(); }, 0);
      return;
    }
    const text = cb?.getData('text');
    if (text == null || !text.includes('\n')) return;
    e.preventDefault();
    const inputEl = $('input');
    const start = inputEl.selectionStart, end = inputEl.selectionEnd;
    const v = inputEl.value;
    inputEl.value = v.slice(0, start) + text.replace(/\r?\n/g, ' ') + v.slice(end);
    FP.activeView().draft = inputEl.value;
    FP.autoGrow();
    updateSendBtnState();
  });

  window.freePi.onSubmitResult(r => {
    if (!r) return;
    const v = FP.view(r.id);
    v.sending = false;                // Y1: lượt đã xong/huỷ ⇒ gỡ nút "Dừng lượt"
    // Lỗi được ghi vào VIEW của tab (không phải cờ toàn cục): mỗi tab một trạng thái
    // riêng, và chấm tab đỏ đúng tab vừa lỗi kể cả khi đang xem tab khác.
    v.turnError = r.ok ? null : { message: r.error || '', reason: r.reason || '', at: Date.now() };
    v.delivery = '';
    v.deliveryDone = '';
    v.queuedNote = r.queued ? 'Tin nhắn mới đã xếp vào hàng đợi — sẽ tự chạy ngay sau lượt hiện tại.' : '';
    if (typeof FP.paintDots === 'function') FP.paintDots();
    if (r.id === S.activeId) {
      FP.renderStateBadge();
      if (typeof FP.renderStopTurn === 'function') FP.renderStopTurn();
      FP.renderChat();
    }
    if (r.ok) { v.pendingSend = null; return; }
    // Text ưu tiên bản main gửi kèm (đúng chuỗi đã bấm gửi), rồi tới bản nháp đang giữ.
    const text = r.text || (v.pendingSend && v.pendingSend.text) || '';
    FP.sendFailed({ id: r.id, text, reason: r.reason, error: r.error });
  });

  // Gateway tự đổi sang model tốn credit (xem model-guard.js): tab bị TẠM DỪNG.
  // Banner nằm ngay trên khung soạn tin của TAB ĐÓ; tab khác không thấy gì.
  window.freePi.onSwap(({ id, swap }) => {
    if (!id || !swap) return;
    const tab = S.tabs.find(t => t.id === id);
    if (tab) tab.swap = swap;
    const v = FP.view(id);
    v.chatKey = '';                 // banner vẽ lại theo tab
    if (id === S.activeId) {
      FP.renderChat();
    } else {
      v.unread = true;
      FP.renderTabs();
    }
    FP.toast(`Dominus phát hiện gateway tự đổi model ở tab "${(tab && tab.title) || 'không tên'}" — tab đang tạm dừng để tránh tốn credit.`, 9000);
  });

  // Agent xin chạy một tool có thể phá dữ liệu (bash/write/edit…) trong tab API.
  // Hộp xác nhận nằm MODAL nên không lỡ tay bấm Enter gửi tin được.
  const approveDlg = $('approveDlg');
  let approveId = null;

  function closeApprove() {
    approveDlg.hidden = true;
    approveId = null;
    $('input').focus();
  }

  function answerApprove(allow, always) {
    const id = approveId;
    if (!id) return;
    closeApprove();
    window.freePi.answerApprove(id, allow && always ? true : allow);
    if (allow && always) FP.toast('Sẽ không hỏi lại tool này trong phiên của tab.');
  }

  window.freePi.onApprove(req => {
    if (!req || !req.id) return;
    approveId = req.id;
    $('approveTool').innerHTML = `<b>${FP.esc(req.name || 'tool')}</b>`;
    let pretty = '';
    try { pretty = JSON.stringify(req.input || {}, null, 2); } catch { pretty = String(req.input || ''); }
    // Tham số dài (file mới…) chỉ hiện phần đầu để hộp thoại không tràn màn hình.
    if (pretty.length > 2000) pretty = pretty.slice(0, 2000) + '\n… (cắt bớt)';
    $('approveInput').textContent = pretty;
    approveDlg.hidden = false;
    $('approveYes').focus();
  });

  $('approveYes').addEventListener('click', () => answerApprove(true, false));
  $('approveAlways').addEventListener('click', () => answerApprove(true, true));
  $('approveNo').addEventListener('click', () => answerApprove(false, false));
  approveDlg.addEventListener('click', e => { if (e.target === approveDlg) answerApprove(false, false); });
  document.addEventListener('keydown', e => {
    if (approveDlg.hidden) return;
    if (e.key === 'Escape') { e.preventDefault(); answerApprove(false, false); }
    if (e.key === 'Enter' && document.activeElement === $('approveYes')) { e.preventDefault(); answerApprove(true, false); }
  });

  window.freePi.onSwapCleared(({ id }) => {
    const tab = S.tabs.find(t => t.id === id);
    if (tab) tab.swap = null;
    FP.view(id).chatKey = '';
    if (id === S.activeId) FP.renderChat();
  });

  // Y1 — nút "Dừng lượt" trong khung soạn tin: huỷ LƯỢT đang chạy (giữ tab).
  {
    const stopBtn = $('stopTurn');
    if (stopBtn) stopBtn.addEventListener('click', async () => {
      const tab = FP.activeTab();
      if (!tab) return;
      stopBtn.disabled = true;
      try {
        const r = await window.freePi.stopTurn(tab.id);
        const v = FP.view(tab.id);
        v.sending = false;
        if (r && r.ok) {
          FP.toast(r.wasBusy
            ? 'Đã dừng lượt — tab vẫn sẵn sàng, gửi tin tiếp được.'
            : 'Không có lượt nào đang chạy.');
        } else if (r && r.reason === 'no-tab') {
          FP.toast('Không thấy tab để dừng.', 5000);
        }
      } catch (err) {
        FP.toast(`Không dừng được lượt: ${(err && err.message) || err}`, 6000);
      } finally {
        stopBtn.disabled = false;
        if (typeof FP.renderStopTurn === 'function') FP.renderStopTurn();
        if ($('input')) $('input').focus();
      }
    });
  }

  // Nút "Tiếp tục" trong banner: gỡ tạm dừng cho tab đang xem.
  $('swapResume').addEventListener('click', async () => {
    const tab = FP.activeTab();
    if (!tab) return;
    const r = await window.freePi.resumeSwap(tab.id);
    if (r && r.ok) {
      tab.swap = null;
      FP.view(tab.id).chatKey = '';
      FP.renderChat();
      $('input').focus();
      FP.toast('Đã gỡ tạm dừng — hãy cân nhắc /compact nếu context đã lớn.');
    } else {
      FP.toast('Không gỡ được tạm dừng — tab có thể đã khởi động lại.', 6000);
    }
  });

  document.addEventListener('click', e => {
    const a = e.target.closest('[data-link]');
    if (a) { e.preventDefault(); window.freePi.openExternal(a.getAttribute('href')); }
  });

  // ------------------------------------------------------------ popup liên kết Workspace / chọn folder chuẩn Codex

  const folderPop = $('folderPop');

  function closeFolderPop() { folderPop.hidden = true; }

  // Đổi trực tiếp thư mục làm việc cho tab hiện tại (hỗ trợ cả Chat đơn lẫn Multi-Agent)
  async function switchActiveTabFolder(targetFolder) {
    const dir = String(targetFolder || '').trim();
    if (!dir) return;
    const tab = FP.activeTab();
    if (!tab) {
      await window.freePi.createTab({ folder: dir });
      return;
    }
    const r = await window.freePi.setFolder(tab.id, dir);
    if (!r || !r.ok) {
      FP.toast((r && r.error) || 'Không liên kết được thư mục làm việc.', { tone: 'err', ms: 5000 });
      return;
    }
    S.meta.folder = dir;
    if (tab.kind === 'multiagent' && FP.maLoad) {
      await FP.maLoad(tab.id);
    } else if (FP.activeView()) {
      FP.activeView().chatKey = '';
      FP.renderChat();
    }
    FP.updateToolbar();
    const leaf = dir.split(/[\\/]/).filter(Boolean).pop() || dir;
    FP.toast(`Đã liên kết Workspace: ${leaf} (mọi file sẽ lưu tại đây)`, { id: 'workspace-link', ms: 3500 });
  }

  $('crumb').addEventListener('click', async () => {
    if (!folderPop.hidden) { closeFolderPop(); return; }
    const r = await window.freePi.recentFolders();
    const tab = FP.activeTab();
    const current = (tab && tab.folder) || S.meta.folder || '';
    const folders = (r && r.folders) || [];

    const activeCard = $('folderActiveCard');
    if (activeCard) {
      const curLeaf = current.split(/[\\/]/).filter(Boolean).pop() || 'Chưa chọn';
      activeCard.innerHTML = `
        <div class="ws-act-top">
          <span class="ws-act-ico" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>
          </span>
          <div class="ws-act-meta">
            <div class="ws-act-title-row">
              <b>${FP.esc(curLeaf)}</b>
              <span class="ws-linked-badge"><i class="ws-dot"></i>Đang liên kết</span>
            </div>
            <div class="ws-act-path" title="${FP.esc(current)}">${FP.esc(current || 'Chưa liên kết thư mục nào')}</div>
          </div>
          ${current ? `<button type="button" class="ws-open-btn" data-open-ws="${FP.esc(current)}" title="Mở thư mục này trong Windows Explorer">Mở</button>` : ''}
        </div>
        ${tab?.mode==='workspace' ? `<div class="ws-config">
          <span>Model</span><b>${FP.esc(tab.model || 'Chưa chọn')}</b>
          <span>Phong cách</span><b>${FP.esc(tab.styleMissing ? 'Không tìm thấy mẫu '+tab.styleMissing : tab.responseStyle?.name || (tab.styleScope==='off'?'Đang tắt':'Mặc định'))}</b>
          <span>Công cụ</span><b>${tab.workspaceAdapter?'Tương thích · chỉ thao tác tệp':'Tự động theo API'}</b>
        </div><div class="ws-act-note">Xem tiến độ ở mũi tên trong chat. Tệp đã sửa có trong bảng thay đổi.</div>`
        : '<div class="ws-act-note">Thư mục làm việc của phiên này.</div>'}
      `;
    }

    const others = folders.filter(f => f && f.toLowerCase() !== current.toLowerCase());
    const rows = [];
    for (const f of others) {
      const leaf = f.split(/[\\/]/).filter(Boolean).pop() || f;
      rows.push(`<div class="pop-row ws-row" data-folder="${FP.esc(f)}" title="Bấm để liên kết Workspace vào: ${FP.esc(f)}">
        <span class="ws-row-ico" aria-hidden="true"><svg viewBox="0 0 24 24" width="13.5" height="13.5" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg></span>
        <span class="ws-row-body">
          <span class="ws-row-name">${FP.esc(leaf)}</span>
          <span class="ws-row-path">${FP.esc(f)}</span>
        </span>
        <span class="ws-row-act">Liên kết</span>
      </div>`);
    }
    $('folderList').innerHTML = rows.join('') || '<div class="pop-empty">Chưa có thư mục gần đây nào khác — bấm nút bên dưới để chọn từ máy.</div>';
    folderPop.hidden = false;
  });

  if ($('folderActiveCard')) {
    $('folderActiveCard').addEventListener('click', e => {
      const btn = e.target.closest('[data-open-ws]');
      if (!btn) return;
      const p = btn.dataset.openWs;
      if (p && window.freePi?.showInFolder) {
        window.freePi.showInFolder(p);
      }
    });
  }

  $('folderList').addEventListener('click', async e => {
    const row = e.target.closest('[data-folder]');
    if (!row) return;
    closeFolderPop();
    await switchActiveTabFolder(row.dataset.folder);
  });

  $('folderPick').addEventListener('click', async () => {
    closeFolderPop();
    const r = await window.freePi.chooseFolder();
    if (r && r.ok && r.folder) await switchActiveTabFolder(r.folder);
  });

  if ($('folderNewTabHere')) {
    $('folderNewTabHere').addEventListener('click', async () => {
      closeFolderPop();
      const tab = FP.activeTab();
      const dir = (tab && tab.folder) || S.meta.folder;
      if (!dir) return;
      if (tab && tab.kind === 'multiagent' && window.freePi?.maCreate) {
        await window.freePi.maCreate({ folder: dir });
      } else {
        await window.freePi.createTab({ folder: dir });
      }
    });
  }

  // ------------------------------------------------------------ menu app

  const appPop = $('appPop');

  // Trạng thái Ultimate Retry (menu hiện dấu ✓ khi bật). Đọc một lần lúc khởi động,
  // cập nhật ngay sau mỗi lần bấm để menu không phải đợi IPC.
  // retryMax = -1 nghĩa là gửi lại VÔ HẠN (do người dùng tự đặt trong hộp thoại).
  let retryOn = false;
  let retryMax = 5;
  const retryLabel = () => (retryOn
    ? `Ultimate Retry: BẬT — ${retryMax < 0 ? 'gửi lại vô hạn' : `thử tối đa ${retryMax} lần`}`
    : 'Ultimate Retry — tự gửi lại khi quá tải (đang TẮT)');
  if (window.freePi.getUltimateRetry) {
    window.freePi.getUltimateRetry()
      .then(r => { retryOn = !!(r && r.on); if (r && r.max !== undefined) retryMax = Number(r.max); })
      .catch(() => {});
  }

  // Bộ icon vector SVG mảnh hiện đại cho menu chính (#appPop)
  const MENU_ICONS = {
    rename: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
    duplicate: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/><line x1="12" x2="12" y1="10" y2="16"/><line x1="9" x2="15" y1="13" y2="13"/></svg>',
    newMa: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="m8.2 10.9 7.6-3.8"/><path d="m8.2 13.1 7.6 3.8"/></svg>',
    sessions: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/></svg>',
    restart: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/></svg>',
    restartFresh: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z"/></svg>',
    closeOthers: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect width="16" height="16" x="4" y="4" rx="2"/><path d="m9.5 9.5 5 5"/><path d="m14.5 9.5-5 5"/></svg>',
    providers: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m15.5 7.5 2.3 2.3a1 1 0 0 0 1.4 0l2.1-2.1a1 1 0 0 0 0-1.4L19 4"/><path d="m21 2-9.6 9.6"/><circle cx="7.5" cy="15.5" r="5.5"/></svg>',
    reloadCatalog: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5V19A9 3 0 0 0 15 21.84"/><path d="M21 5V8"/><path d="M21 12L18 17H22L19 22"/></svg>',
    ultimateRetry: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10"/><path d="m9 12 2 2 4-4"/></svg>',
    license: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="6"/><path d="M15.477 12.89 17 22l-5-3-5 3 1.523-9.11"/></svg>',
    theme: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="13.5" cy="6.5" r=".5" fill="currentColor"/><circle cx="17.5" cy="10.5" r=".5" fill="currentColor"/><circle cx="8.5" cy="7.5" r=".5" fill="currentColor"/><circle cx="6.5" cy="12.5" r=".5" fill="currentColor"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z"/></svg>',
    aiStudio: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z"/></svg>',
    genUiDemo: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="8" height="8" rx="1.8"/><rect x="13" y="3" width="8" height="5" rx="1.6"/><rect x="13" y="10" width="8" height="11" rx="1.8"/><rect x="3" y="13" width="8" height="8" rx="1.8"/></svg>',
    walletMode: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m16 3 4 4-4 4"/><path d="M20 7H4"/><path d="m8 21-4-4 4-4"/><path d="M4 17h16"/></svg>',
    style: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/></svg>',
    keys: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect width="20" height="16" x="2" y="4" rx="2"/><path d="M6 8h.01"/><path d="M10 8h.01"/><path d="M14 8h.01"/><path d="M18 8h.01"/><path d="M7 16h10"/></svg>',
    log: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/><line x1="16" x2="8" y1="13" y2="13"/><line x1="16" x2="8" y1="17" y2="17"/></svg>',
    quit: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" x2="9" y1="12" y2="12"/></svg>'
  };

  function menuGroup(title) {
    return `<div class="app-menu-sec">${title}</div>`;
  }
  function menuSep() {
    return '<div class="app-menu-sep"></div>';
  }
  function menuItem(action, label, opts) {
    const o = typeof opts === 'boolean' ? { on: opts } : (opts || {});
    const ico = MENU_ICONS[action] || '';
    const sub = o.sub ? `<span class="m-sub">${o.sub}</span>` : '';
    const kbd = o.kbd ? `<kbd class="m-kbd">${o.kbd}</kbd>` : '';
    const pill = o.pill ? `<span class="m-pill ${o.pillTone || ''}">${o.pill}</span>` : '';
    return `<div class="pop-row app-row${o.danger ? ' danger' : ''}" data-act="${action}">
      <span class="m-ico">${ico}</span>
      <span class="m-body"><span class="mid">${label}</span>${sub}</span>
      ${pill}${kbd}
    </div>`;
  }

  $('appMenu').addEventListener('click', () => {
    if (!appPop.hidden) { appPop.hidden = true; return; }
    const retryPill = retryOn
      ? (retryMax < 0 ? 'BẬT · ∞' : `BẬT · ${retryMax}×`)
      : 'TẮT';
    $('appList').innerHTML = [
      menuGroup('Tab & Phiên làm việc'),
      menuItem('newMa', 'Tab Multi-agent mới', { kbd: 'Ctrl+Shift+N' }),
      menuItem('duplicate', 'Tab mới cùng thư mục', { kbd: 'Ctrl+T' }),
      menuItem('sessions', 'Lịch sử trò chuyện', { kbd: 'Ctrl+B' }),
      menuItem('rename', 'Đổi tên tab hiện tại…'),
      menuItem('restart', 'Khởi động lại tab', { kbd: 'Ctrl+R' }),
      menuItem('restartFresh', 'Khởi động lại với phiên mới'),
      menuItem('closeOthers', 'Đóng các tab khác'),
      menuSep(),
      menuGroup('Model & Kết nối'),
      menuItem('providers', 'Kết nối API', { sub: 'Nhà cung cấp và API key' }),
      menuItem('ultimateRetry', 'Ultimate Retry', {
        sub: 'Tự động thử lại khi quá tải / đứt luồng',
        pill: retryPill,
        pillTone: retryOn ? 'ok' : ''
      }),
      menuItem('reloadCatalog', 'Tải lại danh sách model', { sub: 'Làm mới toàn bộ catalog nhà cung cấp' }),
      menuSep(),
      menuGroup('Giao diện & Tuỳ chỉnh'),
      menuItem('aiStudio', 'AI Biến đổi Giao diện…', { sub: 'Đổi phong cách bằng câu lệnh · Xem trước & Hoàn tác', pill: 'Live', pillTone: 'ok' }),
      menuItem('theme', 'Giao diện &amp; Hình nền…', { sub: 'Sáng/Tối đồng bộ · ảnh chat · nhịp số dư' }),
      menuItem('genUiDemo', 'Thử thẻ tương tác (GenUI)', { sub: 'Xem mẫu biểu đồ, chọn phương án & checklist' }),
      menuItem('walletMode', 'Hiển thị số dư', { pill: 'Tách ⇄ Gộp' }),
      menuItem('style', 'Phong cách trả lời', { sub: 'Tuỳ biến hành vi & Jailbreak Studio' }),
      menuSep(),
      menuItem('keys', 'Bảng phím tắt'),
      menuItem('log', 'Mở nhật ký gui.log'),
      menuItem('quit', 'Thoát Dominus', { danger: true })
    ].join('');
    appPop.hidden = false;
  });

  $('appList').addEventListener('click', async e => {
    const row = e.target.closest('[data-act]');
    if (!row) return;
    appPop.hidden = true;
    const tab = FP.activeTab();
    switch (row.dataset.act) {
      case 'rename': {
        if (!tab) return;        const name = await FP.ask({ title: 'Đổi tên tab', label: 'Tên tab', value: tab.title || '', ok: 'Đổi tên' });
        if (name != null && name.trim()) {
          const r = await window.freePi.renameTab(tab.id, name.trim());
          if (r && r.ok) FP.toast('Đã đổi tên tab');
          else setStatus((r && r.error) || 'Không đổi được tên tab', 'err');
        }
        return;
      }
      // Ultimate Retry: hỏi SỐ LẦN rồi bật/tắt ngay cho MỌI tab đang mở.
      //   -1  → gửi lại vô hạn cho tới khi xong việc
      //    0  → tắt
      //   n>0  → gửi lại tối đa n lần
      case 'ultimateRetry': {
        const cur = retryOn ? String(retryMax) : '5';
        const ans = await FP.ask({
          title: 'Ultimate Retry',
          label: 'Tổng số lần thử khi gặp lỗi tạm thời (stream đứt / quá tải).\nNhập -1 = gửi lại VÔ HẠN tới khi xong, 0 = TẮT.',
          value: cur,
          ok: 'Áp dụng'
        });
        if (ans == null) return;
        const raw = String(ans).trim();
        const n = Math.trunc(Number(raw));
        if (!raw || !Number.isFinite(n)) {
          FP.toast('Số lần không hợp lệ — nhập số nguyên: -1 = vô hạn, 0 = tắt, 3 = thử tối đa 3 lần', 7000);
          return;
        }
        const on = n !== 0;
        const r = await window.freePi.setUltimateRetry(on, on ? n : undefined);
        if (r && r.ok === false) { FP.toast(r.error || 'Không lưu được thiết lập', 6000); return; }
        retryOn = !!(r && r.on);
        if (r && r.max !== undefined) retryMax = Number(r.max);
        FP.toast(retryOn
          ? `Ultimate Retry: BẬT — ${retryMax < 0 ? 'gửi lại VÔ HẠN tới khi xong việc' : `tự thử lại, tối đa ${retryMax} lần`}`
          : 'Ultimate Retry: TẮT — lỗi sẽ dừng lượt như cũ', 6000);
        return;
      }
      case 'duplicate': window.freePi.createTab({ mode: tab?.mode, folder: tab ? tab.folder : undefined }); return;
      case 'newMa': if (FP.maNewTab) FP.maNewTab(); return;
      case 'restart': window.freePi.restartTab(S.activeId); return;
      case 'restartFresh': window.freePi.restartTab(S.activeId, true); return;
      // pi chỉ có 3 giây để lấy /client-version; trượt là /model mất Particle-1 và model
      // mặc định rơi về deepseek-v4-flash. Đây là nút sửa tay thay vì mở lại app 3–4 lần.
      case 'reloadCatalog': {
        FP.toast('Đang tải lại danh sách model…');
        const r = await window.freePi.warmCatalog(true, S.activeId);
        FP.toast(r && r.ok
          ? `Catalog OK: ${r.models} model (${r.ms} ms) — đã khởi động lại tab`
          : `Không lấy được catalog: ${(r && (r.error || ('HTTP ' + r.status))) || 'lỗi không rõ'} — thử lại sau ít giây`);
        return;
      }
      case 'closeOthers':
        for (const t of S.tabs) if (t.id !== S.activeId) await window.freePi.closeTab(t.id);
        return;
      case 'providers': FP.openProviders(); return;
      case 'aiStudio': FP.openTheme('studio'); return;
      case 'theme': FP.openTheme('general'); return;
      case 'genUiDemo': if (typeof FP.injectGenUiDemo === 'function') FP.injectGenUiDemo(); return;
      case 'style': FP.openJailbreak(); return;
      case 'walletMode': {
        await FP.toggleWalletMode();
        return;
      }
      case 'sessions': FP.toggleSessionsPanel(true); return;
      case 'log': if (S.meta.logFile) window.freePi.showInFolder(S.meta.logFile); return;
      case 'keys':
        FP.toast('Ctrl+T tab mới · Ctrl+W đóng tab · Ctrl+Tab chuyển tab · Ctrl+1..9 · Ctrl+R khởi động lại · Ctrl+B phiên gần đây · Ctrl+` terminal · Ctrl+K gửi phím · Ctrl+Shift+M model', 9000);
        return;
      case 'quit': window.freePi.quit(); return;
    }
  });

  // ------------------------------------------------------------ panel phiên

  const panel = $('sessionsPanel');
  let sessionsCache = [];
  let sessionsIsMa = false;
  let sessionsScope = 'all'; // 'all' (mọi thư mục dự án) | 'folder' (chỉ thư mục hiện tại)

  if ($('showHistory')) {
    $('showHistory').addEventListener('click', () => FP.toggleSessionsPanel());
  }
  if ($('sessionsNewChat')) {
    $('sessionsNewChat').addEventListener('click', async () => {
      FP.toggleSessionsPanel(false);
      if (sessionsIsMa && FP.maNewTab) await FP.maNewTab();
      else {
        const tab = FP.activeTab();
        await window.freePi.createTab({ mode: tab?.mode, folder: (tab && tab.folder) || S.meta.folder });
      }
    });
  }
  if ($('sessionsScopeBar')) {
    $('sessionsScopeBar').addEventListener('click', async e => {
      const btn = e.target.closest('[data-scope]');
      if (!btn || btn.dataset.scope === sessionsScope) return;
      sessionsScope = btn.dataset.scope;
      for (const b of $('sessionsScopeBar').querySelectorAll('[data-scope]')) {
        b.classList.toggle('on', b.dataset.scope === sessionsScope);
      }
      await loadSessionsIntoPanel();
    });
  }

  // Định dạng dung lượng thân thiện (tránh hiển thị "0.0 MB" cho file nhỏ vài KB).
  function fmtSessionSize(bytes) {
    const b = Math.max(0, Number(bytes) || 0);
    if (b < 1024) return `${b} B`;
    if (b < 1024 * 1024) return `${Math.max(1, Math.round(b / 1024))} KB`;
    return `${(b / 1024 / 1024).toFixed(1)} MB`;
  }

  // Làm sạch tiêu đề thô kiểu "<THINKING_RULE>..." hoặc "# Jax — Operating Specification..."
  function parseSessionTitle(raw) {
    const s = String(raw || '').replace(/\s+/g, ' ').trim();
    if (!s) return { badge: '', title: 'Phiên chưa đặt tên' };
    if (/^<THINKING_RULE>/i.test(s)) {
      const rest = s.replace(/^<THINKING_RULE>\s*/i, '').trim();
      return { badge: 'Rule', title: rest || 'Phiên có quy tắc suy nghĩ' };
    }
    const specM = s.match(/^#\s*([A-Za-z0-9_-]{2,24})\s*[—–-]\s*Operating Specification\s*(.*)$/i);
    if (specM) {
      const who = specM[1];
      return { badge: who, title: `Phong cách ${who} · ${specM[2] || 'Phiên làm việc'}` };
    }
    if (/^Phiên\s+[0-9a-f]{6,}$/i.test(s)) {
      return { badge: 'Trống', badgeMuted: true, title: s };
    }
    return { badge: '', title: s };
  }

  // Gom nhóm thời gian trực quan chuẩn Claude / ChatGPT / Cursor
  function sessionDateBucket(mtime) {
    const now = new Date();
    const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const t = new Date(mtime).getTime();
    if (t >= startToday) return 'Hôm nay';
    if (t >= startToday - 86400000) return 'Hôm qua';
    if (t >= startToday - 7 * 86400000) return '7 ngày qua';
    return 'Cũ hơn';
  }

  function renderSessionsList(query) {
    const q = String(query || '').trim().toLowerCase();
    const listEl = $('sessionsList');
    const cntEl = $('sessionsCount');
    const filtered = q
      ? sessionsCache.filter(s => {
        const hay = `${s.title || ''} ${s.id || ''} ${s.agentId || ''} ${s.role || ''}`.toLowerCase();
        return hay.includes(q);
      })
      : sessionsCache;

    if (cntEl) {
      cntEl.textContent = String(filtered.length);
      cntEl.hidden = !sessionsCache.length;
    }

    if (!sessionsCache.length) {
      listEl.innerHTML = `<div class="side-empty">
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/></svg>
        <span>${sessionsIsMa ? 'Đội hình này chưa có lịch sử chạy nào — hãy giao một nhiệm vụ trước.' : 'Chưa có cuộc trò chuyện nào được lưu. Mọi đoạn chat của bạn sẽ tự động lưu tại đây.'}</span>
      </div>`;
      return;
    }
    if (!filtered.length) {
      listEl.innerHTML = '<div class="side-empty"><span>Không tìm thấy đoạn chat nào khớp từ khoá.</span></div>';
      return;
    }

    const openSessionMap = new Map();
    for (const t of (S.tabs || [])) {
      if (t && t.sessionId) openSessionMap.set(t.sessionId, t.id);
    }
    const TRASH_MINI = '<svg viewBox="0 0 24 24" width="12.5" height="12.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>';

    const groups = new Map();
    for (const s of filtered) {
      const b = sessionDateBucket(s.mtime);
      if (!groups.has(b)) groups.set(b, []);
      groups.get(b).push(s);
    }

    const parts = [];
    for (const [label, items] of groups) {
      parts.push(`<div class="side-grp">${FP.esc(label)}<span>${items.length}</span></div>`);
      for (const s of items) {
        const d = new Date(s.mtime);
        const hm = d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
        const dm = d.toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit' });
        const sz = fmtSessionSize(s.size);
        const parsed = parseSessionTitle(s.title);
        const isOpenNow = !sessionsIsMa && openSessionMap.has(s.id);
        const maTag = sessionsIsMa && (s.agentId || s.role)
          ? `<span class="ma-tag${s.current ? ' live' : ''}">${FP.esc(s.agentId || s.role)}${s.current ? ' · đang nối' : ''}</span>`
          : '';
        const openTag = isOpenNow ? '<span class="si-open-pill">Đang mở</span>' : '';
        const badge = parsed.badge
          ? `<span class="si-badge${parsed.badgeMuted ? ' muted' : ''}">${FP.esc(parsed.badge)}</span>`
          : '';
        const folderLeaf = s.folder ? String(s.folder).split(/[\\/]/).filter(Boolean).pop() || '' : '';
        const folderChip = (!sessionsIsMa && folderLeaf)
          ? `<span class="si-folder" title="${FP.esc(s.folder)}">${FP.esc(folderLeaf)}</span><span class="si-dot">·</span>`
          : '';
        const delBtn = !sessionsIsMa
          ? `<button type="button" class="si-del" data-del-session="${FP.esc(s.id)}" data-del-folder="${FP.esc(s.folder || '')}" title="Xoá đoạn chat này">${TRASH_MINI}</button>`
          : '';
        parts.push(`<div class="side-item${isOpenNow ? ' is-open' : ''}" data-session="${FP.esc(s.id)}" data-session-mode="${s.mode === 'ask' ? 'ask' : 'workspace'}" data-session-folder="${FP.esc(s.folder || '')}"${sessionsIsMa ? ` data-agent="${FP.esc(s.agentId || '')}" data-role="${FP.esc(s.role || '')}"` : ''}>
          <div class="t">${openTag}${maTag}${badge}<span class="si-txt">${FP.esc(parsed.title)}</span>${delBtn}</div>
          <div class="m">
            ${sessionsIsMa ? '' : s.mode === 'ask' ? 'Hỏi đáp · ' : 'Workspace · '}${s.mode === 'ask' ? '' : folderChip}<span>${hm} · ${dm}</span>
            <span class="si-dot">·</span>
            <span class="si-sz">${sz}</span>
          </div>
        </div>`);
      }
    }
    listEl.innerHTML = parts.join('');
  }

  let panelOpenedAt = 0;

  async function loadSessionsIntoPanel() {
    const tab = FP.activeTab();
    const folder = tab ? tab.folder : S.meta.folder;
    const isMa = !!(tab && tab.kind === 'multiagent');
    sessionsIsMa = isMa;
    panel.dataset.ma = isMa ? (tab.id || '') : '';
    const titleEl = $('sessionsTitle');
    if (titleEl) titleEl.textContent = isMa ? 'Lịch sử phiên Agent' : 'Lịch sử trò chuyện';
    const scopeBar = $('sessionsScopeBar');
    if (scopeBar) scopeBar.hidden = isMa;
    const folderEl = $('sessionsFolder');
    if (folderEl) {
      const labelTxt = (!isMa && sessionsScope === 'all') ? 'Tự động lưu trên toàn bộ dự án' : (folder || '');
      folderEl.textContent = labelTxt;
      folderEl.title = folder || '';
    }
    $('sessionsList').innerHTML = '<div class="side-empty"><span>Đang tải lịch sử đã lưu…</span></div>';
    const r = isMa
      ? await window.freePi.maSessions(tab.id, 40)
      : await window.freePi.recentSessions(folder, { allFolders: sessionsScope === 'all' });
    sessionsCache = (r && r.sessions) || [];
    const searchEl = $('sessionsSearch');
    renderSessionsList(searchEl ? searchEl.value : '');
  }

  FP.toggleSessionsPanel = async function (force) {
    const open = force === undefined ? panel.hidden : force;
    panel.hidden = !open;
    const histBtn = $('showHistory');
    if (histBtn) histBtn.classList.toggle('on', open);
    if (!open) return;
    panelOpenedAt = performance.now();
    const searchEl = $('sessionsSearch');
    if (searchEl) searchEl.value = '';
    await loadSessionsIntoPanel();
    if (searchEl) searchEl.focus();
  };

  const sessionsSearch = $('sessionsSearch');
  if (sessionsSearch) {
    sessionsSearch.addEventListener('input', () => renderSessionsList(sessionsSearch.value));
    sessionsSearch.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        if (sessionsSearch.value) { sessionsSearch.value = ''; renderSessionsList(''); }
        else FP.toggleSessionsPanel(false);
      }
    });
  }

  $('sessionsClose').addEventListener('click', e => {
    e.stopPropagation();
    FP.toggleSessionsPanel(false);
  });
  $('sessionsList').addEventListener('click', async e => {
    const delBtn = e.target.closest('[data-del-session]');
    if (delBtn) {
      e.stopPropagation();
      const sid = delBtn.dataset.delSession;
      const sfolder = delBtn.dataset.delFolder || '';
      if (!sid) return;
      const r = await window.freePi.deleteSession(sid, sfolder);
      if (r && r.ok) {
        sessionsCache = sessionsCache.filter(x => x.id !== sid);
        renderSessionsList($('sessionsSearch') ? $('sessionsSearch').value : '');
        FP.toast('Đã xoá đoạn chat khỏi lịch sử');
      } else {
        FP.toast('Không xoá được đoạn chat này');
      }
      return;
    }

    const item = e.target.closest('[data-session]');
    if (!item) return;
    const tab = FP.activeTab();
    const targetFolder = item.dataset.sessionFolder || (tab ? tab.folder : S.meta.folder);
    const maId = panel.dataset.ma || ''; // tab MA đang mở panel (rỗng = tab thường)
    if (maId) {
      // Chọn phiên cho MỘT agent của tab MA: lần chạy sau agent đó boot `--session <id>`.
      const state = await window.freePi.maGet(maId);
      const agents = (state && state.state && state.state.config && state.state.config.agents) || [];
      const want = item.dataset.agent || '';
      const byRole = agents.find(a => a && a.role === item.dataset.role);
      const agent = agents.find(a => a && a.id === want) || byRole || agents[0];
      if (!agent) { FP.toast('Tab chưa có agent nào để nối phiên.'); return; }
      const res = await window.freePi.maResumeSession(maId, agent.id, item.dataset.session);
      FP.toggleSessionsPanel(false);
      if (res && res.ok) {
        FP.toast(`Đã nối phiên ${String(item.dataset.session).slice(0, 8)} cho ${agent.name || agent.id} — lần chạy sau sẽ tiếp tục.`, 5000);
        if (FP.maLoad) await FP.maLoad(maId);
      } else {
        FP.toast(`Không mở lại được phiên: ${(res && (res.error || res.code)) || 'không rõ'}`, 6000);
      }
      return;
    }

    FP.toggleSessionsPanel(false);
    // Nếu đoạn chat này đang mở sẵn ở một tab → chuyển thẳng sang tab đó thay vì mở trùng!
    const existingTab = (S.tabs || []).find(t => t && t.kind !== 'multiagent' && t.sessionId === item.dataset.session);
    if (existingTab && FP.switchTab) {
      await FP.switchTab(existingTab.id);
      return;
    }

    const r = await window.freePi.createTab({ mode: item.dataset.sessionMode, folder: targetFolder, resumeId: item.dataset.session });
    const id = (r && r.tab && r.tab.id) || S.activeId;
    const list = await window.freePi.messages(id);
    if (Array.isArray(list)) {
      const v = FP.view(id);
      v.messages = list;
      v.win = 60;
      v.pinned = true;
      v.chatKey = '';
      if (id === S.activeId) { FP.renderChat(); FP.updateStatusFromTabs(); }
    }
  });

  // Đóng popup & ngăn kéo Phiên gần đây khi bấm ra ngoài hoặc nhấn Esc.
  document.addEventListener('click', e => {
    if (!folderPop.hidden && !folderPop.contains(e.target) && !$('crumb').contains(e.target)) closeFolderPop();
    if (!appPop.hidden && !appPop.contains(e.target) && !$('appMenu').contains(e.target)) appPop.hidden = true;
    if (!panel.hidden && performance.now() - panelOpenedAt > 120 && !panel.contains(e.target) && !appPop.contains(e.target) && !$('appMenu').contains(e.target)) {
      FP.toggleSessionsPanel(false);
    }
  });

  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    if (!panel.hidden) {
      e.preventDefault();
      FP.toggleSessionsPanel(false);
      return;
    }
    const themeDlg = $('themeDlg');
    if (themeDlg && !themeDlg.hidden && FP.closeTheme) {
      e.preventDefault();
      FP.closeTheme();
      return;
    }
    const provDlg = $('providersDlg');
    if (provDlg && !provDlg.hidden) {
      e.preventDefault();
      provDlg.hidden = true;
    }
  });

  // Đã gỡ hộp thoại Quyền hạn & Key — Dominus vận hành toàn quyền cục bộ.
  FP.openLicense = function () {};

  boot();
})(window.FP);
