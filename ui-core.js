// Renderer — phần dùng chung: state, markdown mini, đọc trạng thái từ màn hình TUI.
//
// Mỗi tab có một "view" riêng (message, draft, scroll, màn hình TUI) nằm trong
// bộ nhớ renderer, nên chuyển tab là tức thì và không mất chữ đang gõ.
window.FP = window.FP || {};

(function (FP) {
  const S = {
    tabs: [],
    activeId: null,
    views: new Map(),
    meta: { folder: '', recentFolders: [], providers: null, modelsFile: '', logFile: '', cli: {} }
  };
  FP.S = S;

  // ------------------------------------------------------------ helpers

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  // Markdown mini: fenced code (kèm thẻ Generative UI ```dominus-ui + nút Sao chép kiểu Cursor), bảng pipe, checklist, inline code, bold, italic, link.
  function md(text) {
    const blocks = [];
    let s = String(text).replace(/```([\w-]*)\n?([\s\S]*?)```/g, (_m, lang, code) => {
      const clean = code.replace(/\n$/, '');
      const rawLang = (lang || '').trim().toLowerCase();
      if ((rawLang === 'dominus-ui' || rawLang === 'genui' || rawLang === 'dominus_ui') && typeof FP.renderGenUiBlock === 'function') {
        const rendered = FP.renderGenUiBlock(clean);
        if (rendered) {
          blocks.push(rendered);
          return `\u0000${blocks.length - 1}\u0000`;
        }
      }
      const lb = esc((lang || '').trim() || 'code');
      blocks.push(`<div class="code-card"><div class="code-head"><span class="code-lang">${lb}</span><button type="button" class="code-copy" data-copy-code="1"><svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg><span>Sao chép</span></button></div><pre class="code"><code>${esc(clean)}</code></pre></div>`);
      return `\u0000${blocks.length - 1}\u0000`;
    });

    // Khi AI đang stream dở block ```dominus-ui chưa kịp đóng ``` → hiện thẻ chờ mượt thay vì JSON thô
    s = s.replace(/```(?:dominus-ui|genui|dominus_ui)\s*\n?([\s\S]*)$/i, () => {
      blocks.push('<div class="gui-card gui-streaming"><span class="step-spin"></span><span>Đang dựng thẻ tương tác Dominus…</span></div>');
      return `\u0000${blocks.length - 1}\u0000`;
    });

    s = s.replace(
      /^[ \t]*(\|.+\|)[ \t]*\r?\n[ \t]*\|?[ \t]*:?-{2,}:?[ \t]*(\|[ \t]*:?-{2,}:?[ \t]*)*\|?[ \t]*\r?\n((?:[ \t]*\|.*\|[ \t]*(?:\r?\n|$))*)/gm,
      (_m, head, _sep, body) => {
        const cells = row => row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
        const headCells = cells(head);
        const rows = body.split('\n').filter(l => l.trim() && l.includes('|')).map(cells);
        const align = cells(String(_sep || '').replace(/^\|?/, '|').replace(/\|?$/, '|')).map(c => {
          if (/^:-+:$/.test(c)) return 'center';
          if (/^-+:$/.test(c)) return 'right';
          if (/^:-+$/.test(c)) return 'left';
          return '';
        });
        const inline = t => esc(t)
          .replace(/`([^`]+)`/g, '<code>$1</code>')
          .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
        const th = headCells.map((c, i) => `<th${align[i] ? ` style="text-align:${align[i]}"` : ''}>${inline(c)}</th>`).join('');
        const tb = rows.map(r => '<tr>' + headCells.map((_, i) => `<td${align[i] ? ` style="text-align:${align[i]}"` : ''}>${inline(r[i] ?? '')}</td>`).join('') + '</tr>').join('');
        blocks.push(`<div class="table-wrap"><table><thead><tr>${th}</tr></thead><tbody>${tb}</tbody></table></div>`);
        return `\u0000${blocks.length - 1}\u0000`;
      }
    );

    s = esc(s);
    if (typeof FP.enhanceTaskLists === 'function') s = FP.enhanceTaskLists(s);
    s = s.replace(/`([^`\n]+)`/g, '<code>$1</code>');
    s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    s = s.replace(/(https?:\/\/[^\s<)]+)/g, '<a href="$1" data-link>$1</a>');
    s = s.replace(/\u0000(\d+)\u0000/g, (_m, i) => blocks[+i]);
    return s;
  }

  function displayProviderName(p) {
    const s = String(p || '').trim();
    if (!s || /^(free-?pi|free\s+pi|domius)$/i.test(s)) return 'Dominus';
    return s;
  }

  function displayModelRef(ref) {
    const raw = String(ref || '').trim();
    if (!raw) return '';
    const idx = raw.indexOf('/');
    if (idx <= 0) return raw;
    const prov = raw.slice(0, idx);
    const mod = raw.slice(idx + 1);
    if (/^(free-?pi|free\s+pi)$/i.test(prov)) return mod;
    if (/^domius$/i.test(prov)) return `Dominus/${mod}`;
    return raw;
  }

  FP.esc = esc;
  FP.md = md;
  FP.displayProviderName = displayProviderName;
  FP.displayModelRef = displayModelRef;

  // ------------------------------------------------------------ view theo tab

  function view(id) {
    let v = S.views.get(id);
    if (!v) {
      v = {
        messages: [], model: '', title: '', draft: '', pendingSend: null, unread: false, sending: false,
        lines: [], state: { kind: 'ready', label: 'Sẵn sàng' },
        chatKey: '', scrollTop: 0, pinned: true, win: 60, cache: new Map(), keyMode: false, menuOpen: false, booting: true, exitCode: null,
        turnError: null
      };
      S.views.set(id, v);
    }
    return v;
  }
  FP.view = view;

  function activeView() {
    return S.activeId ? view(S.activeId) : view('__none');
  }
  FP.activeView = activeView;

  function activeTab() {
    return S.tabs.find(t => t.id === S.activeId) || null;
  }
  FP.activeTab = activeTab;

  // ------------------------------------------------------------ trạng thái

  const FULL_RULE = /^\s*[─━═]{20,}\s*$/;

  // Đọc vùng đáy màn hình TUI của pi để biết agent đang làm gì.
  // Màn hình TUI: nội dung mới nhất nằm ở đáy màn hình (cuối mảng), nên các phép
  // dò quét ngược từ cuối lên — giữ nguyên hành vi cũ, chỉ đổi chiều duyệt.
  function bottomUp(lines, n) {
    const out = [];
    for (let i = lines.length - 1; i >= 0 && out.length < n; i--) out.push(lines[i]);
    return out;
  }

  // Trạng thái theo màn hình TUI. LUẬT (đồng bộ với screenState() trong ma-turn.js —
  // chỗ này dùng chung cho CẢ tab thường và panel terminal của tab Multi-agent):
  //   Working/Thinking/spinner THẮNG dòng lỗi. "Error: connection…" khi pi còn Working
  //   chỉ là lần thử lại của provider → kind 'working' + retrying:true (nhãn "Đang thử lại"),
  //   KHÔNG tô đỏ, không đánh task failed. Chỉ khi Working biến mất mới báo 'error'.
  const SPINNER = /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏◐◓◑◒]/;
  const WORK_WORD = /\b(Working|Thinking|Retrying|Compacting|Summarizing)\b/i;
  const ERR_WORD = /\b(Error|Failed|Aborted)\b/;
  const NET_ERROR = /(connection|connect|ECONN|ENOTFOUND|ETIMEDOUT|EPIPE|socket hang up|fetch failed|network|socket|timeout|timed out|overloaded|temporarily|rate limit|too many requests|\b(429|500|502|503|504)\b)/i;
  function detectState(lines) {
    let sawSpinner = false;
    let workLine = '';
    let errorLine = '';
    let dialog = '';
    const scan = bottomUp(lines || [], 32);
    for (let i = 0; i < scan.length; i++) {
      const t = (scan[i].text || '').trim();
      if (!t) continue;
      if (/[┌╭]\s*AD\b/.test(t)) continue;
      if (FULL_RULE.test(t)) continue;
      if (/credits left|resets/i.test(t)) continue;
      if (/Try "|^Tip:|\/help for commands/i.test(t)) continue;
      if (/^\/\s/.test(t)) continue;
      if (SPINNER.test(t)) sawSpinner = true;
      if (WORK_WORD.test(t)) { workLine = t; continue; }
      if (ERR_WORD.test(t)) { errorLine = t; continue; }
      if (/[?]$/.test(t) && /\b(sign in|login|allow|continue|trust)\b/i.test(t)) dialog = t;
    }
    // Đang chạy (có Working/Thinking hoặc spinner) → KHÔNG BAO GIỜ báo đỏ.
    if (workLine || sawSpinner) {
      const retrying = !!errorLine && NET_ERROR.test(errorLine);
      return retrying
        ? { kind: 'working', retrying: true, label: 'Đang thử lại' }
        : { kind: 'working', label: workLine ? 'Working' : 'Working' };
    }
    if (errorLine) return { kind: 'error', label: 'Lỗi' };
    if (dialog) return { kind: 'working', label: 'Cần trả lời' };
    return { kind: 'ready', label: 'Sẵn sàng' };
  }
  FP.detectState = detectState;

  // pi vẽ menu chọn (/model, /session…) ngay trong TUI: khi menu mở thì phím phải
  // đi vào PTY chứ không vào textarea.
  const MENU_FOOTER = /(Enter to select|Esc(ape)?\/Ctrl\+C to cancel|Ctrl\+S to set as default|tab scope|enter to save|Press Enter to sign in|press Esc)/i;

  function detectMenu(lines) {
    for (const line of bottomUp(lines || [], 58)) {
      const t = (line.text || '').trim();
      if (t && MENU_FOOTER.test(t)) return true;
    }
    return false;
  }
  FP.detectMenu = detectMenu;

  // Dòng đáy của pi: "53% context · 3,538 + 6,000 credits left".
  // Hiển thị lại đủ hai ví (credits hôm nay + credits bonus), bỏ chữ "left".
  function creditsText(lines) {
    for (const line of bottomUp(lines || [], 44)) {
      const t = (line.text || '').trim();
      const m = t.match(/([\d.,]+)\s*(?:\+\s*([\d.,]+)\s*)?credits? left/i);
      if (m) return m[2] ? `${m[1]} + ${m[2]} credits` : `${m[1]} credits`;
    }
    return '';
  }
  FP.creditsText = creditsText;

  // ------------------------------------------------------------ toast stack kiểu Sonner / Cursor

  const TOAST_ICONS = {
    success: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>',
    error: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/></svg>',
    warn: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>',
    info: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>'
  };

  function inferToastTone(msg) {
    const s = String(msg || '').toLowerCase();
    if (/(lỗi|không thể|không kết nối|thất bại|quá lớn|từ chối|không đọc được|không gửi được|không lưu được|không xoá được|không đổi được)/.test(s)) return 'error';
    if (/(chưa hỗ trợ|tối đa|cảnh báo|chưa có|chưa chọn|tạm dừng|hết hạn|vượt)/.test(s)) return 'warn';
    if (/(đã lưu|đã đặt|đã mở|đã áp dụng|đã sao chép|đã chép|đã chọn|đã đổi|đã chuyển|thành công|hoàn tất|sẵn sàng|đã xoá|đã cập nhật)/.test(s)) return 'success';
    return 'info';
  }

  FP.toast = function (msg, msOrOpts = 3200) {
    const text = String(msg || '').trim();
    if (!text) return;
    const opts = typeof msOrOpts === 'object' && msOrOpts ? msOrOpts : { ms: Number(msOrOpts) || 3200 };
    const ms = Math.max(1600, Math.min(12000, Number(opts.ms) || 3200));
    const tone = opts.tone || inferToastTone(text);
    const toastId = opts.id ? String(opts.id) : '';

    let stack = document.getElementById('toastStack');
    if (!stack) {
      stack = document.createElement('div');
      stack.id = 'toastStack';
      stack.className = 'toast-stack';
      document.body.appendChild(stack);
    }

    const liveItems = [...stack.children].filter(n => !n.dataset.closing);
    // Tự gộp theo khe id (ví dụ 'model-switch'), theo nội dung trùng, hoặc nâng cấp tại chỗ từ "Đang …" → "Đã …"
    let existing = toastId ? liveItems.find(n => n.dataset.toastId === toastId) : null;
    if (!existing) existing = liveItems.find(n => n.dataset.msg === text);
    if (!existing && /^đã\s+/i.test(text)) {
      existing = liveItems.find(n => /^đang\s+/i.test(n.dataset.msg || ''));
    }

    if (existing) {
      if (existing._dismissTimer) clearTimeout(existing._dismissTimer);
      existing.className = `toast-item t-${tone}`;
      existing.dataset.msg = text;
      if (toastId) existing.dataset.toastId = toastId;
      existing.setAttribute('role', tone === 'error' ? 'alert' : 'status');
      existing.style.setProperty('--toast-ms', `${ms}ms`);
      const icoEl = existing.querySelector('.toast-ico');
      const txtEl = existing.querySelector('.toast-txt');
      const barEl = existing.querySelector('.toast-bar');
      if (icoEl) icoEl.innerHTML = TOAST_ICONS[tone] || TOAST_ICONS.info;
      if (txtEl) txtEl.textContent = text;
      if (barEl) {
        barEl.style.animation = 'none';
        void barEl.offsetWidth;
        barEl.style.animation = '';
      }
      if (existing._armTimer) existing._armTimer(ms);
      return;
    }

    while (liveItems.length >= 3) {
      const oldest = liveItems.shift();
      if (oldest) oldest.remove();
    }

    const item = document.createElement('div');
    item.className = `toast-item t-${tone}`;
    item.dataset.msg = text;
    if (toastId) item.dataset.toastId = toastId;
    item.setAttribute('role', tone === 'error' ? 'alert' : 'status');
    item.style.setProperty('--toast-ms', `${ms}ms`);
    item.innerHTML = `<span class="toast-ico" aria-hidden="true">${TOAST_ICONS[tone] || TOAST_ICONS.info}</span><span class="toast-txt">${esc(text)}</span><button type="button" class="toast-x" aria-label="Đóng">×</button><span class="toast-bar" aria-hidden="true"></span>`;

    const dismiss = () => {
      if (item.dataset.closing) return;
      item.dataset.closing = '1';
      if (item._dismissTimer) clearTimeout(item._dismissTimer);
      item.classList.add('leaving');
      setTimeout(() => item.remove(), 180);
    };

    item._armTimer = dur => {
      if (item._dismissTimer) clearTimeout(item._dismissTimer);
      item._dismissTimer = setTimeout(dismiss, dur);
    };
    item._armTimer(ms);
    item.addEventListener('mouseenter', () => { if (item._dismissTimer) clearTimeout(item._dismissTimer); item.classList.add('paused'); });
    item.addEventListener('mouseleave', () => { item.classList.remove('paused'); item._armTimer(1400); });
    item.querySelector('.toast-x').addEventListener('click', dismiss);
    stack.appendChild(item);
  };

  // ------------------------------------------------------------ hộp thoại hỏi một dòng

  // window.prompt không có trong Electron: gọi vào là ném lỗi, handler async chết
  // trước khi kịp gọi IPC nên nút im lặng không làm gì. Mọi chỗ cần hỏi tên đi qua đây.
  // Trả Promise<string|null> — null là người dùng huỷ.
  let askResolve = null;

  function askClose(result) {
    document.getElementById('askDlg').hidden = true;
    const r = askResolve;
    askResolve = null;
    if (r) r(result);
  }

  FP.ask = function ({ title = 'Nhập', label = '', value = '', ok = 'Đồng ý' } = {}) {
    return new Promise(resolve => {
      if (askResolve) askClose(null);          // câu hỏi trước bị thay, không treo promise cũ
      askResolve = resolve;
      document.getElementById('askTitle').textContent = title;
      document.getElementById('askLabel').textContent = label;
      document.getElementById('askOk').textContent = ok;
      const inp = document.getElementById('askInput');
      inp.value = value;
      document.getElementById('askDlg').hidden = false;
      inp.focus();
      inp.select();
    });
  };

  (function wireAsk() {
    const dlg = document.getElementById('askDlg');
    const inp = document.getElementById('askInput');
    const closeBtn = document.getElementById('askClose');
    const submit = () => askClose(inp.value);
    document.getElementById('askOk').addEventListener('click', submit);
    document.getElementById('askCancel').addEventListener('click', () => askClose(null));
    if (closeBtn) closeBtn.addEventListener('click', () => askClose(null));
    dlg.addEventListener('click', e => { if (e.target === dlg) askClose(null); });
    // Phím phải dừng ở đây: hộp thoại khác cũng nghe Escape trên document.
    inp.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); submit(); }
      else if (e.key === 'Escape') { e.preventDefault(); askClose(null); }
    });
  })();

  // ------------------------------------------------------------ hộp thoại xác nhận VIP (thay window.confirm)
  const CFM_ICONS = {
    aurora: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z"/></svg>',
    danger: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>',
    warn: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/></svg>',
    primary: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="3"/><path d="m9 12 2 2 4-4"/></svg>'
  };

  const CFM_BTN_ICONS = {
    play: '<svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg>',
    stop: '<svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="2.5"/></svg>',
    trash: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>',
    check: '<svg viewBox="0 0 24 24" width="13.5" height="13.5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>'
  };

  let cfmResolve = null;
  let cfmWithMeta = false;

  function confirmClose(ok) {
    const dlg = document.getElementById('confirmDlg');
    if (dlg) dlg.hidden = true;
    const cb = document.getElementById('confirmCheck');
    const checked = !!(cb && cb.checked);
    const r = cfmResolve;
    const meta = cfmWithMeta;
    cfmResolve = null;
    cfmWithMeta = false;
    if (r) r(meta ? { ok: !!ok, checked } : !!ok);
  }

  FP.confirm = function (opts = {}) {
    if (typeof opts === 'string') opts = { message: opts };
    const {
      title = 'Xác nhận thao tác',
      subtitle = '',
      message = '',
      bodyHtml = '',
      okText = 'Đồng ý',
      okIcon = '',
      cancelText = 'Huỷ',
      tone = 'primary',
      checkLabel = '',
      checkDefault = false,
      withMeta = false
    } = opts;

    const dlg = document.getElementById('confirmDlg');
    if (!dlg) return Promise.resolve(withMeta ? { ok: true, checked: false } : true);

    return new Promise(resolve => {
      if (cfmResolve) confirmClose(false);
      cfmResolve = resolve;
      cfmWithMeta = !!withMeta;

      const card = document.getElementById('confirmCard');
      if (card) card.dataset.tone = tone;
      const ico = document.getElementById('confirmIcon');
      if (ico) ico.innerHTML = CFM_ICONS[tone] || CFM_ICONS.primary;

      document.getElementById('confirmTitle').textContent = title;
      const subEl = document.getElementById('confirmSub');
      subEl.textContent = subtitle;
      subEl.hidden = !subtitle;

      const msgEl = document.getElementById('confirmMsg');
      msgEl.textContent = message;
      msgEl.hidden = !message;

      const richEl = document.getElementById('confirmRich');
      richEl.innerHTML = bodyHtml || '';
      richEl.hidden = !bodyHtml;

      const chkWrap = document.getElementById('confirmCheckWrap');
      const chkInp = document.getElementById('confirmCheck');
      const chkLbl = document.getElementById('confirmCheckLabel');
      const hasCheck = !!(checkLabel && String(checkLabel).trim());
      chkWrap.hidden = !hasCheck;
      chkWrap.style.display = hasCheck ? '' : 'none';
      chkInp.checked = hasCheck ? !!checkDefault : false;
      chkLbl.textContent = hasCheck ? checkLabel : '';

      const okBtn = document.getElementById('confirmOk');
      const cancelBtn = document.getElementById('confirmCancel');
      const btnIco = okIcon && CFM_BTN_ICONS[okIcon] ? CFM_BTN_ICONS[okIcon] : '';
      okBtn.innerHTML = `${btnIco}<span>${esc(okText)}</span>`;
      okBtn.className = `cfm-btn ${tone}`;
      cancelBtn.textContent = cancelText;

      dlg.hidden = false;
      okBtn.focus();
    });
  };

  (function wireConfirm() {
    const dlg = document.getElementById('confirmDlg');
    if (!dlg) return;
    document.getElementById('confirmOk').addEventListener('click', () => confirmClose(true));
    document.getElementById('confirmCancel').addEventListener('click', () => confirmClose(false));
    document.getElementById('confirmClose').addEventListener('click', () => confirmClose(false));
    dlg.addEventListener('click', e => { if (e.target === dlg) confirmClose(false); });
    document.addEventListener('keydown', e => {
      if (dlg.hidden) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); confirmClose(false); }
      else if (e.key === 'Enter' && document.activeElement !== document.getElementById('confirmCancel')) {
        e.preventDefault(); e.stopPropagation(); confirmClose(true);
      }
    }, true);
  })();

  // ------------------------------------------------------------ giao diện chat

  // Số tin được dựng DOM mỗi lần. Hội thoại vài trăm tin vẫn mượt vì chỉ vẽ phần
  // đuôi (như cửa sổ trượt); cuộn lên đầu sẽ nạp thêm từng đợt CHAT_CHUNK tin.
  const CHAT_CHUNK = 60;

  // Chữ ký rẻ tiền của một tin: độ dài + mẫu ký tự rải đều (mỗi 32 ký tự một mẫu).
  // Chỉ dùng độ dài là KHÔNG đủ: hai lần stream khác nội dung nhưng cùng độ dài sẽ
  // ra cùng chữ ký ⇒ cache/đường tắt "chỉ thay node cuối" coi như không đổi và bỏ
  // vẽ, người dùng thấy chữ cũ đứng hình (hoặc mất chữ vừa stream).
  function sigOfText(s) {
    const t = String(s || '');
    let h = t.length;
    for (let i = 0; i < t.length; i += 32) h = (h * 33 + t.charCodeAt(i)) | 0;
    return h;
  }

  function msgSig(msg) {
    if (!msg) return '0';
    if (msg.live && msg.activity && !msg.text) return 'activity-'+msg.activity.start+'-'+msg.activity.rev;
    if (msg.role === 'changes') return msg.id + (msg.undone ? 'u' : '') + (msg.expired ? 'x' : '');
    if (msg.role === 'user') {
      const ac = Array.isArray(msg.attachments) ? msg.attachments.length : 0;
      return `u${sigOfText(msg.text)}.${ac}`;
    }
    if (msg.role === 'toolResult') return `t${msg.name || ''}:${sigOfText(msg.text)}`;
    const parts = msg.parts || [];
    let n = msg.live ? 7 : 0;
    for (const p of parts) {
      n = (n * 31 + (p.kind ? p.kind.length : 0) + sigOfText(p.text) + (p.running ? 1 : 0)) | 0;
      if (p.name) n = (n * 31 + p.name.length) | 0;
    }
    return `a${parts.length}.${n}`;
  }

  // Một PART thuộc "tiến trình": suy nghĩ, gọi công cụ, hoặc ghi chú của app.
  // (Trước đây chỉ message assistant THUẦN tool mới được coi là tiến trình, nên
  // message "lai" — chữ + tool_calls trong cùng một bước — bị vẽ chip ⚙ ngay
  // trong bong bóng trả lời và chỉ phần toolResult phía sau mới được gộp.)
  function isProgressPart(p) {
    return !!(p && (p.kind === 'thinking' || p.kind === 'tool' || p.kind === 'note'));
  }

  // Tách MỘT message thành các đoạn theo đúng thứ tự đã xảy ra khi stream:
  //   chữ → khối chữ · suy nghĩ/gọi tool → mảnh tiến trình.
  // Nhờ vậy một bước "nghĩ rồi gọi tool" không còn dính chip ⚙ vào bong bóng chữ.
  function segmentsOf(msg) {
    if (!msg) return [];
    if (msg.live && msg.activity && !msg.text) return [];
    if (msg.role === 'toolResult') {
      return [{ kind: 'progress', items: [{ role: 'toolResult', name: msg.name, id: msg.id, text: msg.text }] }];
    }
    if (msg.role !== 'assistant') return [{ kind: 'msg', msg }];

    const parts = msg.parts || [];
    const out = [];
    let run = [];
    let seenText = 0;
    const flush = () => {
      if (run.length) { out.push({ kind: 'progress', items: run.slice() }); run = []; }
    };
    for (const p of parts) {
      if (p && p.kind === 'text') {
        if (!String(p.text || '').trim()) continue;      // chữ rỗng thì bỏ
        flush();
        out.push({ kind: 'msg', msg: { role: 'assistant', parts: [p], text: p.text, cont: seenText > 0, live: !!msg.live } });
        seenText++;
      } else if (isProgressPart(p)) {
        // Ghép kết quả trên bản sao để lần vẽ kế tiếp không đếm lại bước cũ.
        run.push({ role: 'part', part: { ...p } });
      }
    }
    flush();
    // Không có part nào (message cũ chỉ có `text`) → vẽ như cũ.
    if (!out.length && String(msg.text || '').trim()) out.push({ kind: 'msg', msg });
    return out;
  }

  // Gộp các mảnh tiến trình LIỀN NHAU (kể cả xuyên message: suy nghĩ của bước 1 +
  // gọi tool của bước 1 + kết quả tool) thành MỘT khối duy nhất. Câu trả lời chính
  // là các mảnh chữ còn lại, nằm dưới khối đó.
  function buildPieces(messages, from) {
    const pieces = [];
    for (let i = from; i < messages.length; i++) {
      let sub = 0;
      for (const seg of segmentsOf(messages[i])) {
        const last = pieces[pieces.length - 1];
        if (seg.kind === 'progress' && last && last.kind === 'progress') {
          last.items.push(...seg.items);
        } else {
          const roleTag = seg.kind === 'progress' ? 'p' : (seg.msg && seg.msg.role === 'user' ? 'u' : 'a');
          pieces.push({ ...seg, pieceKey: `${roleTag}-${i}-${sub}` });
        }
        sub++;
      }
    }
    for (const p of pieces) if (p.kind === 'progress') p.items = mergeToolResults(p.items);
    return pieces;
  }

  // Ghép kết quả tool vào ĐÚNG lời gọi tool của nó ⇒ mỗi bước chỉ còn MỘT dòng
  // "⚙ tên · N ký tự" (mở ra xem output) thay vì hai dòng gọi + kết quả trùng tên.
  // Ưu tiên khớp theo id (chuẩn OpenAI: tool_call_id), không có id thì khớp theo tên.
  function mergeToolResults(items) {
    const out = [];
    for (const it of items) {
      if (it && it.role === 'toolResult') {
        let target = null;
        for (let i = out.length - 1; i >= 0; i--) {
          const c = out[i];
          if (c.role !== 'part' || !c.part || c.part.kind !== 'tool') continue;
          if (c.part.output != null) continue;
          if (it.id && c.part.id && it.id !== c.part.id) continue;
          if (!it.id && it.name && c.part.name && it.name !== c.part.name) continue;
          target = c;
          break;
        }
        if (target) {
          target.part.output = String(it.text || '');
          target.part.done = true;
          target.part.running = false;
          continue;
        }
      }
      out.push(it);
    }
    return out;
  }

  function fmtBytes(b) {
    const n = Number(b) || 0;
    if (!n) return '';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  }
  FP.fmtBytes = fmtBytes;

  const ICO_TOOL_OK = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';
  const ICO_THINK = '<svg class="ico-think-spark" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z"/></svg>';
  const ICO_THINK_CHEV = '<svg class="think-chev" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
  const ICO_EQ5 = '<span class="ct-eq5" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>';
  const ICO_STEPS = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 17 10 11 4 5"/><line x1="12" x2="20" y1="19" y2="19"/></svg>';

  // Khối suy luận tinh gọn không khung thừa chuẩn Ảnh 3 (Claude / Cursor IDE)
  function thinkBlockHtml(text, isLive = false) {
    const body = String(text || '');
    if (!body.trim()) return '';
    const cls = isLive ? 'think is-live' : 'think';
    const openAttr = isLive ? ' open' : '';
    const leadIco = isLive ? ICO_EQ5 : ICO_THINK;
    const label = isLive ? 'Đang suy nghĩ...' : 'Quá trình suy nghĩ';
    return `<details class="${cls}"${openAttr}><summary>${leadIco}<span class="think-sum-lbl">${label}</span>${ICO_THINK_CHEV}</summary><div class="think-prose">${md(body)}</div></details>`;
  }

  const toolLabels = {
    read:'Đọc tệp',write:'Ghi tệp',edit:'Sửa tệp',ls:'Xem thư mục',glob:'Tìm tệp',
    grep:'Tìm trong mã',bash:'Chạy lệnh',fetch:'Tải tài liệu',todo:'Cập nhật kế hoạch',
    graph_query:'Tra cứu đồ thị',graph_rebuild:'Cập nhật đồ thị'
  };
  function toolLabel(name) {
    return Object.hasOwn(toolLabels,name) ? toolLabels[name] : String(name || 'Công cụ');
  }
  function fileLabel(p) {
    const arg=p.args || {};
    if (p.name === 'bash') {
      // Không hiển thị đối số dòng lệnh có thể chứa khoá.
      return String(arg.command || '').trim().match(/^(?:npm|pnpm|yarn|node|python|py|git|cargo|go|dotnet|npx|deno|bun)\b(?:\s+(?:run\s+)?(?:test|build|lint|check|typecheck|status|diff)\b)?/i)?.[0] || 'Terminal';
    }
    return String(arg.path || (p.name==='glob' && arg.pattern) || (p.name==='ls' && '.') || '').slice(0,400);
  }
  function toolFailed(p) {
    const output=String(p.output ?? p.outcome ?? '');
    if (p.name==='read' && output) return !output.startsWith('# ');
    if (p.name==='glob' && output.startsWith('không có file khớp "')) return false;
    if (p.name==='grep' && output.startsWith('không khớp "')) return false;
    if (/^(?:tool .* lỗi:|người dùng TỪ CHỐI|không |thiếu |đường dẫn |edits\[|tham số JSON|nội dung quá lớn|kết quả quá lớn|tệp quá lớn|Công cụ không khả dụng)/i.test(output)) return true;
    if (p.name==='bash') return /\[exit (?!0\])|đã huỷ lệnh/.test(output);
    if (p.name==='write' || p.name==='edit') return !/^đã (ghi|sửa) /.test(output);
    return false;
  }
  FP.toolFailed=toolFailed;
  function elapsed(ms) {
    const sec=Math.max(0,Math.floor(ms/1000));
    return sec<60 ? sec+' giây' : Math.floor(sec/60)+' phút '+sec%60+' giây';
  }
  function activityHtml(msg) {
    const a=msg.activity;
    const rows=msg.parts.filter(p=>p.kind==='tool'||p.kind==='note');
    const last=rows.at(-1);
    const tools=rows.filter(p=>p.kind==='tool');
    const latest=tools.at(-1);
    let title='Đang chờ model phản hồi';
    let target='';
    if (a.phase==='tool_prepare' || a.phase==='tool_start') {
      title=(a.phase==='tool_prepare'?'Chuẩn bị ':'Đang ')+toolLabel(a.name).toLowerCase();
      target=a.file || (a.phase==='tool_start' && latest ? fileLabel(latest) : '');
      if (a.chars) target+=' · '+a.chars.toLocaleString('vi-VN')+' ký tự';
    } else if (a.phase==='retry' && a.retryCode==='queue_full') title='Máy chủ đang bận · tự thử lại';
    else if (a.phase==='retry' || a.phase==='note') title='Đang thử kết nối lại';
    else if (a.phase==='queue') title='Đang chờ máy chủ';
    else if (a.phase==='receiving') title='Đang nhận phản hồi từ model';
    else if (a.phase==='step') title='Đang chờ model phản hồi · bước '+a.step;
    else if (a.phase==='workspace_note') title=last?.text || title;
    else if (latest) {
      title=toolFailed(latest)?'Thao tác chưa thành công':'Đang chờ bước tiếp theo';
      target=fileLabel(latest);
    }
    const list=rows.slice(-60).reverse().map(p=>{
      if (p.kind==='note') return `<div class="act-row note"><i>·</i><span>${esc(p.text)}</span></div>`;
      const state=p.running?'running':toolFailed(p)?'failed':'done';
      const file=fileLabel(p);
      const label=state==='running'?'Đang chạy':state==='failed'?'Chưa thành công':'Xong';
      const reason=state==='failed' && p.name==='read' ? String(p.outcome||'').split('\n')[0].slice(0,150) : '';
      return `<div class="act-row ${state}"><i>${p.running?'…':state==='failed'?'!':'✓'}</i><span>${esc(toolLabel(p.name))} ${file?`<code>${esc(file)}</code>`:''}${reason?'<br>'+esc(reason):''}</span><small>${label}${p.duration>=1000?' · '+elapsed(p.duration):''}</small></div>`;
    }).join('');
    return `<summary>${ICO_EQ5}<span class="act-title">${esc(title)}${target?` <code>${esc(target)}</code>`:''}</span><time data-start="${a.start}">${elapsed(Date.now()-a.start)}</time>${ICO_THINK_CHEV}</summary>
      <div class="act-log"><div class="act-head">Hoạt động Workspace · ${tools.length} thao tác</div>
      ${list || '<div class="act-row note">Chưa có công cụ nào được gọi.</div>'}
      ${!tools.length?'<div class="act-hint">Chưa có thao tác ghi tệp.</div>':''}</div>`;
  }
  setInterval(()=>{
    const clock=document.querySelector('#chat .act-live time[data-start]');
    if (clock) clock.textContent=elapsed(Date.now()-Number(clock.dataset.start));
  },1000);

  // Giữ trạng thái mở riêng cho từng lượt, kể cả khi chuyển tab.
  document.getElementById('chat').addEventListener('toggle',e=>{
    if (!e.target.matches('.act-live') || !e.target.isConnected) return;
    FP.activeView().openActivity=e.target.open?e.target.dataset.turn:'';
  },true);

  function renderClaudeThinkingHtml(tab, v, afterTools) {
    const st = FP.tabState ? FP.tabState(tab) : {};
    const rawMod = displayModelRef((v && v.model) || (tab && tab.model) || '');
    const shortMod = rawMod ? (rawMod.split('/').pop() || rawMod) : '';
    const modInline = shortMod ? `<span class="ai-dot-sep" aria-hidden="true">•</span><span class="ai-mod-inline">${esc(shortMod)}</span>` : '';
    const headline = st.retrying
      ? 'Đang tự động thử lại...'
      : (afterTools ? 'Đang tổng hợp kết quả...' : 'Đang suy nghĩ...');
    const subline = st.retrying
      ? 'Máy chủ đang bận tạm thời — Dominus đang tự kết nối lại cho bạn.'
      : (afterTools ? 'Đang phân tích kết quả công cụ và biên soạn câu trả lời.' : 'Đang phân tích ngữ cảnh dự án và chuẩn bị phản hồi.');
    const live=v.messages.find(m=>m.live && m.activity);
    const activity=live?.activity;
    return `<div class="msg assistant is-thinking" role="status" aria-live="polite">
      <div class="who">
        <span class="ai-av is-prism is-live"><img src="build/icon.png" alt="Dominus" draggable="false"></span>
        <span class="ai-brand">Dominus</span>
        ${modInline}
      </div>
      ${activity ? `<details class="think-inline-live act-live" data-turn="${activity.start}" ${v.openActivity===String(activity.start)?'open':''}>${activityHtml(live)}</details>` : `<details class="think-inline-live">
        <summary>${ICO_EQ5}<span class="ct-shimmer">${headline}</span>${ICO_THINK_CHEV}</summary>
        <div class="think-inline-note">${subline}</div>
      </details>`}
    </div>`;
  }

  // Một bước trong khối tiến trình: tiêu đề luôn hiện, chi tiết mở ra khi bấm.
  function progressItemHtml(item) {
    if (!item) return '';
    if (item.role === 'part') {
      const p = item.part || {};
      if (p.kind === 'thinking') {
        return thinkBlockHtml(p.text, false);
      }
      if (p.kind === 'note') {
        const body = String(p.text || '');
        return body.trim() ? `<div class="step note">${esc(body)}</div>` : '';
      }
      const name = esc([toolLabel(p.name),fileLabel(p)].filter(Boolean).join(' · '));
      const running = !!(p.running && !p.done && p.output == null);
      if (running) {
        return `<div class="step running"><span class="step-spin"></span><span class="sname">${name}</span><span class="slen">đang thực thi…</span></div>`;
      }
      const out = String(p.output == null ? '' : p.output);
      if (toolFailed(p)) return `<details class="step"><summary><span class="act-error">!</span><span class="sname">${name}</span><span class="slen">Chưa thành công</span></summary><pre>${esc(out.slice(0,4000))}</pre></details>`;
      if (!out.trim()) return `<div class="step"><span class="step-ok">${ICO_TOOL_OK}</span><span class="sname">${name}</span></div>`;
      return `<details class="step"><summary><span class="step-ok">${ICO_TOOL_OK}</span><span class="sname">${name}</span><span class="slen">${out.length.toLocaleString('en-US')} ký tự</span></summary><pre>${esc(out.slice(0, 4000))}</pre></details>`;
    }
    const name = esc(item.name || 'bước');
    const body = String(item.text || '');
    if (!body.trim()) return `<div class="step"><span class="step-ok">${ICO_TOOL_OK}</span><span class="sname">${name}</span></div>`;
    return `<details class="step"><summary><span class="step-ok">${ICO_TOOL_OK}</span><span class="sname">${name}</span><span class="slen">${body.length.toLocaleString('en-US')} ký tự</span></summary><pre>${esc(body.slice(0, 4000))}</pre></details>`;
  }

  function progressHtml(items) {
    const names = items
      .map(it => (it.role === 'part' ? (it.part && it.part.name) : it.name))
      .map(n => String(n || '').trim()).filter(Boolean);
    const uniq = [...new Set(names)];
    const label = uniq.slice(0, 4).join(', ') + (uniq.length > 4 ? ', …' : '');
    const anyRunning = items.some(it => it.role === 'part' && it.part && it.part.running && !it.part.done && it.part.output == null);
    const onlyThink = items.length > 0 && items.every(it => it.role === 'part' && it.part && it.part.kind === 'thinking');
    const title = onlyThink ? 'Suy nghĩ của AI' : 'Tiến trình công cụ';
    const body = items.map(progressItemHtml).filter(Boolean).join('');
    if (!body) return '';
    const nameChip = label ? `<span class="pnames">${esc(label)}</span>` : '';
    const headIco = anyRunning ? '<span class="step-spin"></span>' : `<span class="p-ico">${onlyThink ? ICO_THINK : ICO_STEPS}</span>`;
    return `<details class="progress${anyRunning ? ' is-running' : ''}"><summary>${headIco}<span class="ptitle">${title}</span><span class="pcount">${items.length} bước</span>${nameChip}</summary><div class="pbody">${body}</div></details>`;
  }

  function renderUserAttachments(atts) {
    if (!Array.isArray(atts) || !atts.length) return '';
    const imgs = atts.filter(a => a && a.kind === 'image' && a.dataUrl);
    const files = atts.filter(a => a && a.kind === 'file');
    let out = '<div class="msg-atts">';
    if (imgs.length) {
      out += '<div class="msg-imgs">' + imgs.map(im =>
        `<button type="button" class="msg-img-btn" data-zoom-img="${esc(im.dataUrl)}" title="${esc(im.name || 'Xem ảnh')}"><img src="${esc(im.dataUrl)}" alt="${esc(im.name || '')}"></button>`
      ).join('') + '</div>';
    }
    if (files.length) {
      out += '<div class="msg-files">' + files.map(f => {
        const sz = f.size ? `<span class="mf-sz">${esc(fmtBytes(f.size))}</span>` : '';
        return `<span class="msg-file-chip" title="${esc(f.path || f.rel || f.name)}"><svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/></svg><span class="mf-nm">${esc(f.rel || f.name)}</span>${sz}</span>`;
      }).join('') + '</div>';
    }
    out += '</div>';
    return out;
  }

  // Cắt chuỗi an toàn theo UTF-16 surrogate pair và ưu tiên ranh giới từ mượt mà ở nhịp cuối
  function sliceLiquidText(str, len) {
    const s = String(str || '');
    if (len >= s.length) return s;
    let cut = Math.max(1, len);
    const code = s.charCodeAt(cut - 1);
    if (code >= 0xD800 && code <= 0xDBFF && cut < s.length) cut++;
    return s.slice(0, cut);
  }

  // Gắn con trỏ laser Aurora phát sáng ngay tại mũi chữ đang chảy trực tiếp
  function injectAuroraCaret(html) {
    const caret = '<span class="fp-aurora-caret" aria-hidden="true"></span>';
    const raw = String(html || '');
    if (!raw) return caret;
    // Không chèn con trỏ vào bên trong thẻ tương tác dominus-ui
    if (raw.includes('gui-card') && raw.trim().endsWith('</div>')) return raw;
    const m = raw.match(/<\/(p|li|h[1-6]|blockquote|code|pre)>\s*$/i);
    if (m && m.index != null) {
      return raw.slice(0, m.index) + caret + raw.slice(m.index);
    }
    return raw + caret;
  }

  function assistantPlainTextOf(msg) {
    if (!msg) return '';
    const parts = Array.isArray(msg.parts) ? msg.parts : [];
    const txts = parts.filter(p => p && p.kind === 'text').map(p => String(p.text || ''));
    if (txts.length) return txts.join('');
    return String(msg.text || '');
  }

  // Dựng dữ liệu thành phần của tin nhắn để có thể vá DOM tại chỗ (0 nhấp nháy, 0 dựng lại node .msg)
  function buildMsgParts(v, msg, opts = {}) {
    const pieceKey = opts.pieceKey || '';
    const entering = !!opts.entering;
    const overrideText = opts.overrideText !== undefined ? opts.overrideText : null;
    const forceStreaming = !!opts.forceStreaming;

    if (msg.role === 'user') {
      const shownText = msg.displayText !== undefined ? msg.displayText : msg.text;
      const attHtml = renderUserAttachments(msg.attachments);
      const txtHtml = String(shownText || '').trim() ? `<div class="user-prose">${md(shownText)}</div>` : '';
      const cls = `msg user${entering ? ' is-entering' : ''}`;
      const keyAttr = pieceKey ? ` data-piece-key="${esc(pieceKey)}"` : '';
      return {
        cls,
        html: `<div class="${cls}"${keyAttr}><div class="who"><span>Bạn</span>${msg.queued ? '<span class="msg-q-tag">Hàng đợi</span>' : ''}</div><div class="body-txt">${attHtml}${txtHtml}</div></div>`
      };
    }

    if (msg.role === 'assistant') {
      let inner = '';
      let hasThink = false;
      const isLiveNow = !!(msg.live || forceStreaming);
      const parts = msg.parts || [];
      const hasTextPart = parts.some(x => x && x.kind === 'text' && String(x.text || '').trim()) || !!String(msg.text || '').trim();

      if (overrideText !== null) {
        for (const p of parts) {
          if (p && p.kind === 'thinking') {
            hasThink = true;
            inner += thinkBlockHtml(p.text, false);
          }
        }
        if (String(overrideText).length > 0 || isLiveNow) {
          inner += md(overrideText);
        }
      } else if (parts.length) {
        for (const p of parts) {
          if (p.kind === 'text') inner += md(p.text);
          else if (p.kind === 'thinking') {
            hasThink = true;
            inner += thinkBlockHtml(p.text, !!(isLiveNow && !hasTextPart));
          }
        }
      } else if (String(msg.text || '').trim()) {
        inner += md(msg.text);
      }

      if (!inner) return { cls: '', html: '' };
      if (isLiveNow && hasTextPart) {
        inner = injectAuroraCaret(inner);
      }

      const cont = msg.cont ? ' cont' : '';
      const liveCls = isLiveNow ? ' is-streaming' : (opts.justDone ? ' is-just-done' : '');
      const enterCls = entering ? ' is-entering' : '';
      const activeTabObj = activeTab();
      const rawMod = displayModelRef(msg.model || (v && v.model) || (activeTabObj && activeTabObj.model) || '');
      const shortMod = rawMod ? (rawMod.split('/').pop() || rawMod) : '';
      const modInline = shortMod ? `<span class="ai-dot-sep" aria-hidden="true">•</span><span class="ai-mod-inline">${esc(shortMod)}</span>` : '';
      const livePill = isLiveNow ? '<span class="stream-pill"><span class="stream-dot"></span><span>Đang phản hồi</span></span>' : '';
      const whoInner = `<span class="ai-av is-prism${isLiveNow ? ' is-live' : ''}"><img src="build/icon.png" alt="Dominus" draggable="false"></span><span class="ai-brand">Dominus</span>${modInline}${livePill}`;
      const whoHtml = msg.cont ? '' : `<div class="who">${whoInner}</div>`;
      const actionsInner = `<button type="button" class="msg-act-btn" data-copy-msg="1" title="Sao chép toàn bộ câu trả lời"><svg viewBox="0 0 24 24" width="12.5" height="12.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg><span>Sao chép</span></button>`;
      const actionsHtml = isLiveNow ? '' : `<div class="msg-actions">${actionsInner}</div>`;
      const cls = `msg assistant${cont}${liveCls}${enterCls}${hasThink ? ' has-think' : ''}`;
      const keyAttr = pieceKey ? ` data-piece-key="${esc(pieceKey)}"` : '';

      return {
        cls,
        isLiveNow,
        whoInner: msg.cont ? '' : whoInner,
        bodyInner: inner,
        actionsInner: isLiveNow ? '' : actionsInner,
        html: `<div class="${cls}"${keyAttr}>${whoHtml}<div class="body-txt">${inner}</div>${actionsHtml}</div>`
      };
    }

    if (msg.role === 'toolResult') {
      const keyAttr = pieceKey ? ` data-piece-key="${esc(pieceKey)}"` : '';
      return {
        cls: 'msg tools',
        html: `<div class="msg tools"${keyAttr}>${progressItemHtml({ role: 'toolResult', name: msg.name, text: msg.text })}</div>`
      };
    }
    return { cls: '', html: '' };
  }

  // Vá trực tiếp node .msg.assistant đang hiển thị trên DOM để KHÔNG BAO GIỜ giật/chớp animation khi stream 60fps
  function patchAssistantNodeInPlace(node, data) {
    if (!node || !data || !data.html) return false;
    const keepDone = node.classList.contains('is-just-done') && !data.isLiveNow;
    const nextCls = data.cls.replace(/\bis-entering\b/g, '').replace(/\s+/g, ' ').trim() + (keepDone && !data.cls.includes('is-just-done') ? ' is-just-done' : '');
    if (node.className !== nextCls) node.className = nextCls;

    if (data.whoInner) {
      let whoEl = node.querySelector(':scope > .who');
      if (!whoEl) {
        whoEl = document.createElement('div');
        whoEl.className = 'who';
        node.prepend(whoEl);
      }
      if (whoEl._lastWho !== data.whoInner) {
        whoEl.innerHTML = data.whoInner;
        whoEl._lastWho = data.whoInner;
      }
    }

    const bodyEl = node.querySelector(':scope > .body-txt');
    if (bodyEl) {
      bodyEl.innerHTML = data.bodyInner;
    } else {
      return false;
    }

    let actEl = node.querySelector(':scope > .msg-actions');
    if (data.actionsInner) {
      if (!actEl) {
        actEl = document.createElement('div');
        actEl.className = 'msg-actions is-revealing';
        actEl.innerHTML = data.actionsInner;
        node.appendChild(actEl);
      }
    } else if (actEl) {
      actEl.remove();
    }
    return true;
  }

  // Bộ điều tốc Liquid Stream 60fps: giúp cả câu trả lời ngắn trả về tức thì lẫn câu dài stream từng đợt
  // đều tuôn chữ mượt như lụa với con trỏ laser Aurora dẫn đường.
  function ensureLiquidLoop(v) {
    if (!v || !v.liquid || v.liquid.raf) return;
    const stepFrame = () => {
      if (!v.liquid) return;
      v.liquid.raf = 0;
      const lq = v.liquid;
      const targetLen = lq.targetText.length;
      if (lq.shown < targetLen) {
        const rem = targetLen - lq.shown;
        // Tốc độ thích ứng: câu ngắn lướt mượt ~400ms, câu dài tự tăng tốc để không bao giờ trễ
        const step = Math.max(2, Math.min(48, Math.ceil(rem * 0.18)));
        lq.shown = Math.min(targetLen, lq.shown + step);
      }

      const stillInterpolating = lq.shown < targetLen;
      const stillLive = !!lq.sourceLive || stillInterpolating;
      const justFinished = !stillLive && !lq.finishedPainted;
      if (justFinished) lq.finishedPainted = true;

      if (v === activeView()) {
        const chatEl = document.getElementById('chat');
        const node = chatEl ? chatEl.querySelector(`[data-piece-key="${lq.key}"]`) : null;
        if (node && lq.lastMsg) {
          const data = buildMsgParts(v, lq.lastMsg, {
            pieceKey: lq.key,
            entering: false,
            overrideText: stillLive ? sliceLiquidText(lq.targetText, lq.shown) : null,
            forceStreaming: stillLive,
            justDone: justFinished
          });
          patchAssistantNodeInPlace(node, data);
          if (v.pinned !== false && chatEl) {
            chatEl.scrollTop = chatEl.scrollHeight;
          }
        }
      }

      if (stillInterpolating) {
        lq.raf = requestAnimationFrame(stepFrame);
      }
    };
    v.liquid.raf = requestAnimationFrame(stepFrame);
  }

  // HTML cho một tin; cache theo chữ ký cho các tin tĩnh đã hoàn tất.
  function msgHtml(v, msg, opts = {}) {
    const isDynamic = !!(msg && msg.live) || opts.entering || opts.overrideText !== undefined || opts.forceStreaming || opts.justDone;
    const sig = `${opts.pieceKey || ''}:${msgSig(msg)}`;
    const cache = v.cache || (v.cache = new Map());
    if (!isDynamic) {
      const hit = cache.get(sig);
      if (hit !== undefined) return hit;
    }
    const built = buildMsgParts(v, msg, opts);
    if (!isDynamic && built.html) {
      if (cache.size > 800) cache.clear();
      cache.set(sig, built.html);
    }
    return built.html;
  }

  // Nạp thêm một đợt tin cũ hơn (nút "tin cũ hơn" hoặc cuộn lên sát đầu).
  FP.chatMore = function () {
    const v = activeView();
    if (!v || !v.messages.length) return false;
    const win = v.win || CHAT_CHUNK;
    if (win >= v.messages.length) return false;
    v.win = win + CHAT_CHUNK;
    const el = document.getElementById('chat');
    const prevHeight = el.scrollHeight;
    const prevTop = el.scrollTop;
    v.chatKey = '';
    FP.renderChat();
    // Giữ nguyên nội dung đang đọc: bù đúng phần vừa chèn thêm ở trên.
    el.scrollTop = prevTop + (el.scrollHeight - prevHeight);
    return true;
  };

  // Banner "gateway tự đổi model": hiện/ẩn theo tab ĐANG XEM. Mỗi tab một trạng thái
  // riêng nên banner cũng phải đổi theo tab, không phải một cờ toàn cục.
  // Nguyên nhân: server đổi engine sau lưng client ⇒ credit bị trừ mà pi vẫn ghi
  // model như cũ (xem model-guard.js).
  function swapText(tab) {
    const s = tab && tab.swap;
    if (!s) return '';
    const served = String(s.served || '');
    const raw = String(s.declared || '');
    const declared = raw ? raw.split('/').pop() : '';
    const cost = s.billable
      ? 'Lượt này bị tính credit (ước tính ~200 credit mỗi 1M token).'
      : 'Model này không nằm trong nhóm miễn phí nên có thể bị tính credit.';
    const from = declared ? ` trong khi bạn đang chọn <b>${esc(declared)}</b>` : '';
    return `Dominus phát hiện gateway tự đổi sang model <b>${esc(served)}</b>${from} vì pool miễn phí đã quá tải. ${cost}`;
  }
  FP.swapText = swapText;

  FP.renderSwapBanner = function () {
    const el = document.getElementById('swapBanner');
    if (!el) return;
    const tab = activeTab();
    const on = !!(tab && tab.swap);
    el.dataset.show = on ? '1' : '0';
    if (!on) return;
    const txt = document.getElementById('swapText');
    if (txt) txt.innerHTML = swapText(tab);
  };

  // Vẽ hội thoại của tab đang xem. Mỗi tab giữ scrollTop riêng và trạng thái "đang
  // bám đáy": đang ở đáy thì tự cuộn theo tin mới, đang xem ở giữa thì giữ nguyên.
  FP.renderChat = function () {
    const chatEl = document.getElementById('chat');
    const v = activeView();
    const tab = activeTab();

    // Tuyệt đối không bao giờ bật #chat hoặc #boot khi đang đứng ở tab Multi-Agent (tránh chồng 2 giao diện)
    if (tab && tab.kind === 'multiagent') {
      const bootEl = document.getElementById('boot');
      if (bootEl) bootEl.hidden = true;
      if (chatEl) chatEl.hidden = true;
      const compEl = document.querySelector('.composer');
      if (compEl) compEl.hidden = true;
      if (FP.maApplyPanel) FP.maApplyPanel();
      return;
    }

    // Banner đổi model độc lập với việc có tin mới hay không ⇒ vẽ ở mọi lần render.
    FP.renderSwapBanner();

    // Tab đang boot: hiện khung chờ thay vì "chưa có tin nhắn".
    const booting = tab && tab.status === 'booting' && !v.messages.length;
    document.getElementById('boot').hidden = !booting;
    chatEl.hidden = !!booting;
    if (booting) {
      document.getElementById('bootText').textContent = tab.exitCode != null
        ? `Dominus đã kết thúc (mã ${tab.exitCode})`
        : 'Đang khởi động Dominus… (các tab khác vẫn dùng được)';
      return;
    }

    const all = v.messages;
    const isBusy = !!(tab && tab.kind !== 'multiagent' && (tab.busy || v.sending));
    const needOptimistic = !!(
      isBusy &&
      v.pendingSend &&
      (String(v.pendingSend.text || '').trim() || (Array.isArray(v.pendingSend.attachments) && v.pendingSend.attachments.length)) &&
      all.length <= (v.pendingSend.baseCount || 0)
    );
    const renderList = needOptimistic
      ? [...all, { role: 'user', text: v.pendingSend.text || '', displayText: v.pendingSend.text || '', attachments: v.pendingSend.attachments || [] }]
      : all;

    const pinned = v.pinned !== false;
    const prev = v.paint || { from: 0, count: 0, sigs: [], thinking: false };
    let win = Math.max(CHAT_CHUNK, v.win || CHAT_CHUNK);
    let from = Math.max(0, renderList.length - win);
    // Đang đọc phần giữa mà có tin mới: nới cửa sổ để không mất tin đang xem.
    if (!pinned && from > prev.from && prev.from > 0) {
      win += from - prev.from;
      v.win = win;
      from = prev.from;
    }

    const sigs = [];
    for (let i = from; i < renderList.length; i++) sigs.push(msgSig(renderList[i]));
    const pieces = buildPieces(renderList, from);

    // Khởi tạo danh sách mảnh đã hiển thị cho lịch sử mở sẵn (để mở lại đoạn chat cũ hiện tức thì 0ms,
    // chỉ những câu hỏi & câu trả lời MỚI sinh ra trong phiên mới chạy hiệu ứng phóng & chảy chữ 60fps!)
    const seenKeys = v.seenPieceKeys || (v.seenPieceKeys = new Set());
    if (!v.historySeeded) {
      v.historySeeded = true;
      if (!isBusy && !needOptimistic) {
        for (const p of pieces) if (p.pieceKey) seenKeys.add(p.pieceKey);
      }
    }
    if (isBusy || needOptimistic) {
      v.lastActiveTurnTs = Date.now();
    }

    const lastPiece = pieces[pieces.length - 1];
    const toolRunning = !!(
      lastPiece &&
      lastPiece.kind === 'progress' &&
      lastPiece.items.some(it => it.role === 'part' && it.part && it.part.running && !it.part.done && it.part.output == null)
    );
    const assistantStreaming = !!(
      lastPiece &&
      lastPiece.kind === 'msg' &&
      lastPiece.msg &&
      lastPiece.msg.role === 'assistant' &&
      lastPiece.msg.live &&
      msgHtml(v, lastPiece.msg, { pieceKey: lastPiece.pieceKey })
    );
    const showThinking = isBusy && !toolRunning && !assistantStreaming;
    const afterTools = !!(lastPiece && (lastPiece.kind === 'progress' || (lastPiece.kind === 'msg' && lastPiece.msg && lastPiece.msg.role === 'toolResult')));
    const stInfo = FP.tabState ? FP.tabState(tab) : {};
    const key = `${from}/${renderList.length}/${showThinking ? 1 : 0}/${stInfo.retrying ? 1 : 0}/${sigs.join(',')}`;
    if (key === v.chatKey) return;          // không có gì đổi thì khỏi đụng DOM
    v.chatKey = key;
    // Chỉ cập nhật nội dung đang chạy, giữ nguyên nút mũi tên và vị trí cuộn.
    const current=renderList.at(-1);
    const details=chatEl.querySelector('details.act-live');
    if (showThinking && current?.live && current.activity && details &&
        details.dataset.turn===String(current.activity.start) && prev.thinking &&
        prev.from===from && prev.count===renderList.length &&
        prev.sigs.slice(0,-1).join(',')===sigs.slice(0,-1).join(',')) {
      const box=document.createElement('details');
      box.innerHTML=activityHtml(current);
      const log=details.querySelector('.act-log');
      const scroll=log.scrollTop;
      details.querySelector('summary').innerHTML=box.querySelector('summary').innerHTML;
      log.innerHTML=box.querySelector('.act-log').innerHTML;
      log.scrollTop=scroll;
      prev.sigs=sigs;
      if (pinned) chatEl.scrollTop=chatEl.scrollHeight;
      FP.syncMorphWorkspace?.();
      return;
    }

    // Kích hoạt / cập nhật bộ chảy chữ Liquid Stream 60fps cho câu trả lời Assistant mới nhất
    const recentTurn = isBusy || (v.lastActiveTurnTs && Date.now() - v.lastActiveTurnTs < 12000);
    if (
      lastPiece &&
      lastPiece.kind === 'msg' &&
      lastPiece.msg &&
      lastPiece.msg.role === 'assistant'
    ) {
      const fullTxt = assistantPlainTextOf(lastPiece.msg);
      const isBrandNewAssistant = !seenKeys.has(lastPiece.pieceKey);
      if ((isBrandNewAssistant && recentTurn && fullTxt.length > 0) || (v.liquid && v.liquid.key === lastPiece.pieceKey)) {
        if (!v.liquid || v.liquid.key !== lastPiece.pieceKey) {
          v.liquid = {
            key: lastPiece.pieceKey,
            shown: Math.min(fullTxt.length, 3),
            targetText: fullTxt,
            sourceLive: !!lastPiece.msg.live,
            lastMsg: lastPiece.msg,
            finishedPainted: false,
            raf: 0
          };
        } else {
          v.liquid.targetText = fullTxt;
          v.liquid.sourceLive = !!lastPiece.msg.live;
          v.liquid.lastMsg = lastPiece.msg;
          if (v.liquid.shown > fullTxt.length) v.liquid.shown = fullTxt.length;
        }
      }
    }

    const renderOnePieceHtml = (p) => {
      if (p.msg?.role === 'changes') return FP.changeCard(p.msg);
      if (p.kind === 'progress') {
        seenKeys.add(p.pieceKey);
        return progressHtml(p.items);
      }
      const isNew = !seenKeys.has(p.pieceKey);
      if (p.pieceKey) seenKeys.add(p.pieceKey);
      const lq = v.liquid && v.liquid.key === p.pieceKey ? v.liquid : null;
      if (lq && (lq.shown < lq.targetText.length || lq.sourceLive)) {
        return msgHtml(v, p.msg, {
          pieceKey: p.pieceKey,
          entering: isNew,
          overrideText: sliceLiquidText(lq.targetText, lq.shown),
          forceStreaming: true
        });
      }
      return msgHtml(v, p.msg, { pieceKey: p.pieceKey, entering: isNew });
    };

    const pp = v.paint;
    // Đường tắt 1: Chuyển từ dòng "ılılı Đang suy nghĩ..." sang bong bóng trả lời đầu tiên mà KHÔNG đụng chạm các tin phía trên!
    const morphFromThinking = pp && pp.thinking && !showThinking
      && pp.from === from && pieces.length === (pp.pieces || 0) + 1
      && chatEl.lastElementChild && chatEl.lastElementChild.classList.contains('is-thinking');
    if (morphFromThinking && lastPiece) {
      const htmlPiece = renderOnePieceHtml(lastPiece);
      if (htmlPiece) {
        chatEl.lastElementChild.outerHTML = htmlPiece;
        v.paint = { from, count: renderList.length, sigs, pieces: pieces.length, thinking: false };
        if (pinned) chatEl.scrollTop = chatEl.scrollHeight;
        if (v.liquid && v.liquid.key === lastPiece.pieceKey) ensureLiquidLoop(v);
        if (typeof FP.syncMorphWorkspace === 'function') FP.syncMorphWorkspace();
        return;
      }
    }

    // Đường tắt 2: Khi đang stream phản hồi hoặc vừa chốt xong lượt — VÁ TRỰC TIẾP bên trong node cuối (KHÔNG gán outerHTML để dứt điểm chớp/nhảy khung!)
    const sameShape = pp && !pp.thinking && !showThinking
      && pp.from === from && pp.count === renderList.length && pp.pieces === pieces.length
      && pp.sigs.length === sigs.length && pieces.length > 0
      && sigs.slice(0, -1).join(',') === pp.sigs.slice(0, -1).join(',');
    if (sameShape) {
      const node = chatEl.lastElementChild;
      if (node && lastPiece.kind === 'msg' && lastPiece.msg && lastPiece.msg.role === 'assistant' && node.classList.contains('assistant') && !node.classList.contains('is-thinking')) {
        seenKeys.add(lastPiece.pieceKey);
        const lq = v.liquid && v.liquid.key === lastPiece.pieceKey ? v.liquid : null;
        const stillLive = lq ? (lq.shown < lq.targetText.length || lq.sourceLive) : !!lastPiece.msg.live;
        const justDone = !stillLive && node.classList.contains('is-streaming');
        const data = buildMsgParts(v, lastPiece.msg, {
          pieceKey: lastPiece.pieceKey,
          entering: false,
          overrideText: (lq && stillLive) ? sliceLiquidText(lq.targetText, lq.shown) : null,
          forceStreaming: stillLive,
          justDone
        });
        if (patchAssistantNodeInPlace(node, data)) {
          v.paint = { from, count: renderList.length, sigs, pieces: pieces.length, thinking: false };
          if (pinned) chatEl.scrollTop = chatEl.scrollHeight;
          if (lq && lq.shown < lq.targetText.length) ensureLiquidLoop(v);
          return;
        }
      }

      const htmlPiece = lastPiece.kind === 'progress'
        ? progressHtml(lastPiece.items)
        : renderOnePieceHtml(lastPiece);
      if (node && htmlPiece) {
        node.outerHTML = htmlPiece;
        v.paint = { from, count: renderList.length, sigs, pieces: pieces.length, thinking: false };
        if (pinned) chatEl.scrollTop = chatEl.scrollHeight;
        if (v.liquid && v.liquid.key === lastPiece.pieceKey) ensureLiquidLoop(v);
        return;
      }
    }

    // Đường tắt 3: Người dùng vừa bấm gửi câu hỏi mới (thêm 1 tin user + dòng Đang suy nghĩ vào cuối) — chèn nối tiếp thay vì xoá toàn bộ #chat!
    const appendedAtEnd = pp && !pp.thinking && pp.from === from && from === 0
      && pieces.length > (pp.pieces || 0) && (pp.pieces || 0) > 0
      && sigs.slice(0, pp.sigs.length).join(',') === pp.sigs.join(',')
      && !chatEl.querySelector('.chat-hero');
    if (appendedAtEnd) {
      let extraHtml = '';
      for (let idx = pp.pieces; idx < pieces.length; idx++) {
        extraHtml += renderOnePieceHtml(pieces[idx]);
      }
      if (showThinking) {
        extraHtml += renderClaudeThinkingHtml(tab, v, afterTools);
      }
      if (extraHtml) {
        chatEl.insertAdjacentHTML('beforeend', extraHtml);
        v.paint = { from, count: renderList.length, sigs, pieces: pieces.length, thinking: showThinking };
        if (pinned) {
          chatEl.scrollTop = chatEl.scrollHeight;
          requestAnimationFrame(() => { chatEl.scrollTop = chatEl.scrollHeight; });
        }
        if (v.liquid) ensureLiquidLoop(v);
        if (typeof FP.syncMorphWorkspace === 'function') FP.syncMorphWorkspace();
        return;
      }
    }

    let html = '';
    if (from > 0) html += `<button class="more-old" id="chatMore">Hiện ${from.toLocaleString('en-US')} tin cũ hơn</button>`;
    for (const p of pieces) {
      html += renderOnePieceHtml(p);
    }
    if (showThinking) {
      html += renderClaudeThinkingHtml(tab, v, afterTools);
    }
    if (!html) {
      const fullFolder = (tab && tab.folder) ? String(tab.folder) : '';
      const folderLeaf = fullFolder ? (fullFolder.split(/[\\/]/).filter(Boolean).pop() || fullFolder) : 'Chọn thư mục dự án';
      const folderStr = fullFolder ? `Workspace: ${folderLeaf}` : 'Chọn thư mục dự án';
      const rawMod = displayModelRef(v.model || (tab && tab.model) || '');
      const modelStr = rawMod || 'Tự động chọn model';
      const ARROW = '<svg class="hc-arr" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></svg>';
      const CHEV = '<svg class="hp-chev" viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
      if (tab?.mode === 'ask') {
        html = `<div class="chat-hero ask-home">
          <img class="ask-mark" src="build/icon.png" alt="Dominus" draggable="false">
          <h2>Hôm nay bạn muốn hỏi gì?</h2>
          <p>Trò chuyện, tìm ý tưởng hoặc cùng đọc tài liệu bạn gửi.</p>
          <div class="ask-ideas">
            <button data-quick-prompt="Giải thích bằng ví dụ đơn giản giúp mình về "><svg viewBox="0 0 24 24"><path d="M3 5q5-2 9 1 4-3 9-1v14q-5-2-9 1-4-3-9-1zM12 6v14"/></svg>Giải thích</button>
            <button data-quick-prompt="Gợi ý cho mình 5 ý tưởng về "><svg viewBox="0 0 24 24"><path d="M9 17c0-3-4-3-4-8a7 7 0 0 1 14 0c0 5-4 5-4 8zM10 21h4"/></svg>Lên ý tưởng</button>
            <button data-quick-prompt="Viết lại đoạn sau cho rõ ràng, tự nhiên hơn. "><svg viewBox="0 0 24 24"><path d="m4 16 13-13 4 4-13 13-5 1zM14 6l4 4"/></svg>Viết lại</button>
            <button data-quick-action="attach"><svg viewBox="0 0 24 24"><path d="M5 3h9l5 5v13H5zM14 3v6h5M9 13h6M9 17h4"/></svg>Đọc tài liệu</button>
          </div>
        </div>`;
      } else html = `<div class="chat-hero">
        <div class="hero-aura" aria-hidden="true"></div>
        <div class="hero-logo-wrap">
          <div class="hero-ring" aria-hidden="true"></div>
          <div class="hero-logo"><img src="build/icon.png" alt="Dominus" draggable="false"></div>
        </div>
        <div class="hero-eyebrow"><span class="he-dot"></span><span>DOMINUS WORKSPACE</span></div>
        <h2 class="hero-title">Hôm nay chúng ta xây dựng gì nào?</h2>
        <p class="hero-sub">Mọi tệp tạo và render đều được lưu gọn trong <b>${esc(folderLeaf)}</b> — chọn hoặc đổi thư mục dự án ngay bên dưới.</p>
        <div class="hero-meta">
          <button type="button" class="hero-pill clickable" data-hero-act="folder" title="${esc(fullFolder ? `Workspace đang liên kết: ${fullFolder}\n(Bấm để chọn / đổi thư mục dự án)` : 'Bấm để chọn hoặc đổi thư mục dự án')}">
            <svg viewBox="0 0 24 24" width="12.5" height="12.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>
            <span>${esc(folderStr)}</span>${CHEV}
          </button>
          <button type="button" class="hero-pill accent clickable" data-hero-act="model" title="Bấm để chọn Model thực thi (Ctrl+Shift+M)">
            <svg viewBox="0 0 24 24" width="12.5" height="12.5" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect width="14" height="14" x="5" y="5" rx="2.5"/><rect width="6" height="6" x="9" y="9" rx="1"/><path d="M9 2v3"/><path d="M15 2v3"/><path d="M9 19v3"/><path d="M15 19v3"/><path d="M2 9h3"/><path d="M2 15h3"/><path d="M19 9h3"/><path d="M19 15h3"/></svg>
            <span>${esc(modelStr)}</span>${CHEV}
          </button>
          <button type="button" class="hero-pill clickable" data-hero-act="sessions" title="Mở Lịch sử trò chuyện đã lưu (Ctrl+B)">
            <svg viewBox="0 0 24 24" width="12.5" height="12.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/></svg>
            <span>Lịch sử trò chuyện</span>
          </button>
        </div>
        <div class="hero-grid">
          <button type="button" class="hero-card" data-quick-prompt="Khảo sát cấu trúc thư mục hiện tại, tóm tắt kiến trúc chính và các điểm cần lưu ý.">
            <span class="hc-ico hc-cyan"><svg viewBox="0 0 24 24" width="15.5" height="15.5" fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg></span>
            <span class="hc-body"><b>Phân tích cấu trúc dự án</b><small>Đọc codebase, bản đồ thư mục và giải thích luồng chính</small></span>
            ${ARROW}
          </button>
          <button type="button" class="hero-card" data-quick-prompt="Kiểm tra các file quan trọng trong dự án, tìm lỗi tiềm ẩn hoặc điểm nghẽn hiệu năng và đề xuất cách sửa.">
            <span class="hc-ico hc-emerald"><svg viewBox="0 0 24 24" width="15.5" height="15.5" fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10"/><path d="m9 12 2 2 4-4"/></svg></span>
            <span class="hc-body"><b>Rà soát lỗi &amp; tối ưu code</b><small>Phát hiện bug tiềm ẩn, rà logic và tự động vá sạch</small></span>
            ${ARROW}
          </button>
          <button type="button" class="hero-card" data-quick-prompt="Hãy giúp tôi thiết kế và viết một tính năng mới sạch đẹp, có xử lý lỗi đầy đủ cho dự án này: ">
            <span class="hc-ico hc-indigo"><svg viewBox="0 0 24 24" width="15.5" height="15.5" fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg></span>
            <span class="hc-body"><b>Xây dựng tính năng mới</b><small>Thiết kế kiến trúc, viết code chuẩn và kiểm thử ngay</small></span>
            ${ARROW}
          </button>
          <button type="button" class="hero-card" data-quick-action="attach">
            <span class="hc-ico hc-rose"><svg viewBox="0 0 24 24" width="15.5" height="15.5" fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/></svg></span>
            <span class="hc-body"><b>Đính kèm Ảnh &amp; Tệp ngữ cảnh</b><small>Dán ảnh UI (Ctrl+V), kéo thả file hoặc gõ @ chọn tệp</small></span>
            ${ARROW}
          </button>
        </div>
        <div class="hero-quick-bar">
          <button type="button" class="hq-chip" data-hero-act="ma">
            <svg viewBox="0 0 24 24" width="12.5" height="12.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="12" r="2.3"/><circle cx="18" cy="6" r="2.3"/><circle cx="18" cy="18" r="2.3"/><path d="m8.1 10.9 7.8-3.8"/><path d="m8.1 13.1 7.8 3.8"/></svg>
            <span>Đội hình Multi-Agent</span>
          </button>
          <button type="button" class="hq-chip" data-hero-act="studio">
            <svg viewBox="0 0 24 24" width="12.5" height="12.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z"/></svg>
            <span>AI Biến đổi Giao diện</span>
          </button>
          <button type="button" class="hq-chip" data-hero-act="genui">
            <svg viewBox="0 0 24 24" width="12.5" height="12.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="8" height="8" rx="1.6"/><rect x="13" y="3" width="8" height="5" rx="1.6"/><rect x="13" y="10" width="8" height="11" rx="1.6"/><rect x="3" y="13" width="8" height="8" rx="1.6"/></svg>
            <span>Xem thẻ tương tác mẫu</span>
          </button>
        </div>
      </div>`;
    }

    const prevHeight = chatEl.scrollHeight;
    const prevTop = chatEl.scrollTop;
    v.paint = { from, count: renderList.length, sigs, pieces: pieces.length, thinking: showThinking };
    chatEl.innerHTML = html;

    if (pinned) chatEl.scrollTop = chatEl.scrollHeight;
    else if (prev.from && from < prev.from) chatEl.scrollTop = prevTop + (chatEl.scrollHeight - prevHeight);
    else chatEl.scrollTop = prevTop || v.scrollTop || 0;

    if (pinned) requestAnimationFrame(() => { chatEl.scrollTop = chatEl.scrollHeight; });
    if (v.liquid && lastPiece && v.liquid.key === lastPiece.pieceKey && v.liquid.shown < v.liquid.targetText.length) {
      ensureLiquidLoop(v);
    }
    // Tab Multi-agent không dùng khung chat: ui-multiagent.js ẩn/hiện panel.
    if (FP.maApplyPanel) FP.maApplyPanel();
    if (typeof FP.syncMorphWorkspace === 'function') FP.syncMorphWorkspace();
  };

  // ------------------------------------------------------------ tiện ích UI

  FP.autoGrow = function () {
    const inputEl = document.getElementById('input');
    inputEl.style.height = 'auto';
    inputEl.style.height = Math.min(inputEl.scrollHeight, 160) + 'px';
  };

  FP.setStatus = function (text) {
    document.getElementById('status').textContent = text;
  };

  // Trạng thái của MỘT tab — nguồn duy nhất cho cả chấm tab (ui-tabs.js) lẫn nhãn
  // toolbar. Chế độ API không còn màn hình TUI nên KHÔNG thể suy trạng thái từ
  // v.state (v.state chỉ được cập nhật khi applyScreen chạy, mà screen:update chỉ
  // gửi cho tab đang xem ⇒ tab nền luôn nằm ở "Sẵn sàng"). Dùng dữ liệu thật đã có:
  //   tab.busy   — AgentTab.summary() phát qua tabs:update
  //   v.sending  — vừa bấm gửi, chưa nhận chat:submit-result
  //   v.turnError— lượt vừa kết thúc với ok:false
  //   tab.paused — tab tạm dừng vì gateway tự đổi model
  FP.tabState = function (tab) {
    if (!tab) return { kind: 'ready', label: 'Sẵn sàng' };
    const v = view(tab.id);
    const st = v.state || {};
    if (tab.status === 'booting') return { kind: 'booting', label: 'Đang khởi động' };
    if (tab.status === 'exited') return { kind: 'exited', label: 'Đã kết thúc' };
    if (tab.status === 'error') return { kind: 'error', label: 'Lỗi' };
    if (tab.busy || v.sending) {
      return { kind: 'working', retrying: !!st.retrying, label: st.retrying ? 'Đang thử lại' : 'Đang chạy' };
    }
    if (tab.paused) return { kind: 'working', label: 'Tạm dừng' };
    if (v.turnError) return { kind: 'error', label: 'Lỗi' };
    // Tab CLI cũ (còn TUI) giữ nguyên cách đọc trạng thái từ màn hình.
    if (st.kind === 'working') return { kind: 'working', retrying: !!st.retrying, label: st.label || 'Đang chạy' };
    if (st.kind === 'error') return { kind: 'error', label: 'Lỗi' };
    return { kind: 'ready', label: 'Sẵn sàng' };
  };

  // Badge trạng thái trên toolbar (thuộc tab đang xem).
  FP.renderStateBadge = function () {
    const el = document.getElementById('state');
    if (!el) return;
    const st = FP.tabState(activeTab());
    const cls = st.kind === 'working' ? 'working'
      : st.kind === 'error' ? 'error'
        : st.kind === 'ready' ? 'ready' : 'off';
    el.className = `state ${cls}`;
    el.textContent = st.label;
  };

  // Y1 — hiện/ẩn nút "Dừng lượt" theo trạng thái tab đang xem.
  // Có lượt đang chạy khi: tab báo `busy` (từ tabs:update) HOẶC vừa bấm gửi mà chưa
  // nhận kết quả (v.sending) — trường hợp sau để nút hiện NGAY khi bấm Enter, không
  // phải chờ tabs:update kế tiếp.
  FP.renderStopTurn = function () {
    const btn = document.getElementById('stopTurn');
    if (!btn) return;
    const sendBtn = document.getElementById('sendBtn');
    const inp = document.getElementById('input');
    const tab = activeTab();
    const v = activeView();
    const running = !!(tab && (tab.busy || v.sending));
    btn.hidden = !running;
    // Khi đang trả lời và ô nhập trống → nhường trọn vị trí đẹp cho nút Dừng kiểu ChatGPT/Cursor;
    // hễ người dùng gõ tiếp câu hỏi mới (xếp hàng đợi) thì hiện lại nút Gửi ngay bên cạnh.
    const hasDraft = !!((inp && inp.value && inp.value.trim()) || (Array.isArray(v.attachments) && v.attachments.length));
    if (sendBtn) sendBtn.hidden = running && !hasDraft;

    const delivery = document.getElementById('chatDelivery');
    const isRealErr = !!(v.turnError && v.turnError.reason !== 'cancelled' && v.turnError.message);
    const text = !tab || tab.kind === 'multiagent'
      ? ''
      : isRealErr
        ? v.turnError.message
        : (running && v.queuedNote ? v.queuedNote : '');
    delivery.hidden = !text;
    delivery.textContent = text;
    delivery.classList.toggle('error', isRealErr);
    btn.title = running
      ? 'Dừng phản hồi đang chạy (giữ nguyên tab)'
      : 'Dừng phản hồi đang chạy';
  };

  // ------------------------------------------------------------ gửi tin thất bại
  // Câu báo lỗi theo `reason` mà Tab.deliverPrompt / main.js trả về. Giữ ở MỘT chỗ để
  // mọi đường gửi (khung nhập, jailbreak, retry) báo cùng một câu dễ hiểu.
  const SEND_ERRORS = {
    'no-tab': 'Không có tab nào đang mở để gửi tin.',
    'empty': 'Tin nhắn trống.',
    'tab-dead': 'Dominus trong tab này đã kết thúc — bấm ↻ để khởi động lại rồi gửi lại.',
    'not-ready': 'Dominus chưa sẵn sàng khung soạn tin nên tin chưa gửi được — tin vẫn nằm trong ô nhập.',
    'not-delivered': 'Dominus chưa nhận được tin nhắn — tin vẫn nằm trong ô nhập, hãy thử gửi lại.',
    'ui-blocked': 'Không đóng được menu hiện tại nên chưa gửi tin — tin vẫn nằm trong ô nhập.',
    'write-failed': 'Không gửi được tín hiệu tới phiên — tin vẫn nằm trong ô nhập.',
    'error': 'Không gửi được tin nhắn — tin vẫn nằm trong ô nhập, hãy thử lại.'
  };

  FP.sendErrorText = function (reason) {
    return SEND_ERRORS[String(reason || '')] || SEND_ERRORS.error;
  };

  // Một chỗ DUY NHẤT xử lý "gửi không được": trả text về ĐÚNG tab đã gửi (kể cả khi
  // người dùng đã chuyển sang tab khác), rồi báo lỗi RÕ bằng cả toast lẫn dòng trạng
  // thái. Trước đây chỗ gọi chỉ trả text khi tab còn đang xem, nên tab nền mất hẳn
  // chữ vừa gõ (draft đã bị xoá lúc gửi) mà không ai báo gì.
  FP.sendFailed = function ({ id, text, reason, error } = {}) {
    const v = id ? view(id) : null;
    const body = typeof text === 'string' ? text : '';
    if (v) {
      v.pendingSend = null;
      if (body) v.draft = body;
    }
    const msg = error || FP.sendErrorText(reason);
    const inputEl = document.getElementById('input');
    if (inputEl && id && id === S.activeId && body && !inputEl.value.trim()) {
      inputEl.value = body;
      inputEl.focus();
      if (FP.autoGrow) FP.autoGrow();
    }
    if (FP.toast) FP.toast(msg, 9000);
    FP.setStatus(msg);
    return msg;
  };

  // ------------------------------------------------------------ phím

  const KEY_SEQ = {
    ArrowUp: '\x1b[A', ArrowDown: '\x1b[B', ArrowRight: '\x1b[C', ArrowLeft: '\x1b[D',
    Enter: '\r', Escape: '\x1b', Tab: '\t', Backspace: '\x7f', Delete: '\x1b[3~',
    Home: '\x1b[H', End: '\x1b[F', PageUp: '\x1b[5~', PageDown: '\x1b[6~', ' ': ' '
  };

  FP.KEY_SEQ = KEY_SEQ;

  FP.forwardKey = function (e) {
    if (e.key === 'Tab' && e.shiftKey) return '\x1b[Z';
    const seq = KEY_SEQ[e.key];
    if (seq) return seq;
    if (e.key.length === 1) {
      if (e.ctrlKey) return String.fromCharCode(e.key.toUpperCase().charCodeAt(0) - 64);
      return e.key;
    }
    return null;
  };

  // Chế độ gửi phím trực tiếp vào PTY cũ: TUYỆT ĐỐI không kích hoạt trên tab API
  // để tránh khoá phím Enter và không gửi được tin nhắn chat.
  FP.keysToTui = function () {
    const tab = activeTab();
    if (!tab || tab.api || tab.kind === 'multiagent') return false;
    const v = activeView();
    return !!(v.keyMode || v.menuOpen);
  };
})(window.FP);
