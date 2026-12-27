// Renderer — hộp thoại Phong cách Jailbreak.
//
// Form vẽ từ schema của main (không khai báo field lần thứ hai ở đây). Prompt
// sinh ra bằng cách thay đoạn trong bản Jax hardcode, nên preview là diff thật
// giữa bản gốc và bản ghép — dòng nào giữ, dòng nào thêm, dòng nào bị bỏ.
window.FP = window.FP || {};

(function (FP) {
  const S = FP.S;
  const $ = id => document.getElementById(id);
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  const UI = {
    open: false,
    groups: [], traits: [], builtins: [], bases: [],
    base: 'jax',           // nền đang dựng trên: id của bản có sẵn ('jax' | 'hau-gai')
    styles: [],            // bản của người dùng
    imported: [],
    activeModel: '',       // model hiện tại của tab đang mở
    activeStyleName: '',   // tên phong cách đang áp dụng trên tab
    detected: null,        // { family, familyLabel, modelRef, displayModel }
    autoSwitch: true,      // tự chuyển sang model nhận diện được khi bấm Áp dụng
    isTeam: false,
    sel: null,             // { kind:'builtin'|'user'|'imported'|'new', id, name }
    values: {},
    text: '',
    report: [],
    baseLines: [],         // dòng của Jax hardcode (để diff)
    showOld: false,
    fullPreview: false,
    codeFind: '',
    filter: '',
    busy: false,
    timer: null,
    schema: null
  };
  FP.jbUI = UI;

  // ------------------------------------------------------------ tiện ích

  function isOn(v) {
    return v === true || (typeof v === 'string' && v.trim() !== '') || (Array.isArray(v) && v.length > 0);
  }

  function isBuiltin(id) { return UI.builtins.some(b => b.id === id); }

  function currentBuiltin() {
    return UI.sel && UI.sel.kind === 'builtin' ? UI.builtins.find(b => b.id === UI.sel.id) : null;
  }

  function setStatus(text, kind) {
    const el = $('jbStatus');
    el.textContent = text || '';
    el.className = 'prov-status' + (kind ? ' ' + kind : '');
  }

  // ---------------------------------------------- nền của bản đang dựng

  function baseOf(id) {
    const want = String(id || 'jax');
    return UI.bases.find(b => b.id === want) || UI.bases.find(b => b.id === 'jax') || null;
  }

  function baseLabel() {
    const b = baseOf(UI.base);
    return b ? b.name : 'Jax';
  }

  // Thanh "bản gốc": người dùng phải thấy ngay prompt đang dựng trên nền nào —
  // chọn Hầu Gái rồi bấm Bản mới mà rơi về Jax là lỗi im lặng.
  function renderBase() {
    const b = baseOf(UI.base);
    if (!b) return;
    $('jbBaseName').textContent = b.name;
    $('jbBaseMeta').textContent = b.bytes ? `${b.lines || 0} dòng · ${(b.bytes / 1024).toFixed(1)} KB` : '';
    $('jbSub').textContent = `Nền: ${b.name}`;
  }

  // ------------------------------------------------------------ diff theo dòng

  // LCS trên mảng dòng — đủ nhanh cho ~400 dòng và cho ra đúng cái người dùng cần
  // thấy: dòng nào bị thay, dòng nào mới.
  function diffLines(a, b) {
    const n = a.length, m = b.length;
    if (n * m > 4_000_000) return null;          // cắt cho an toàn với file lạ
    const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    const ops = [];
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (a[i] === b[j]) { ops.push({ t: '=', s: a[i] }); i++; j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) { ops.push({ t: '-', s: a[i] }); i++; }
      else { ops.push({ t: '+', s: b[j] }); j++; }
    }
    while (i < n) ops.push({ t: '-', s: a[i++] });
    while (j < m) ops.push({ t: '+', s: b[j++] });
    return ops;
  }

  // ------------------------------------------------------------ rail

  const ICO_SPARK = '<svg class="jbr-ico" viewBox="0 0 24 24" width="12.5" height="12.5" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z"/></svg>';
  const ICO_SLIDE = '<svg class="jbr-ico" viewBox="0 0 24 24" width="12.5" height="12.5" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><line x1="21" x2="14" y1="4" y2="4"/><line x1="10" x2="3" y1="4" y2="4"/><line x1="21" x2="12" y1="12" y2="12"/><line x1="8" x2="3" y1="12" y2="12"/><line x1="21" x2="16" y1="20" y2="20"/><line x1="12" x2="3" y1="20" y2="20"/><line x1="14" x2="14" y1="2" y2="6"/><line x1="8" x2="8" y1="10" y2="14"/><line x1="16" x2="16" y1="18" y2="22"/></svg>';
  const ICO_FILE = '<svg class="jbr-ico" viewBox="0 0 24 24" width="12.5" height="12.5" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/></svg>';

  // Tự nhận diện tệp phong cách phù hợp với họ model đang chọn (vd: geminineon ↔ gemini-4-neon, gpt6_1 ↔ gpt-6, deeppseek ↔ deepseek)
  function matchesActiveModel(styleName, modelRef) {
    const s = String(styleName || '').toLowerCase().replace(/[^a-z0-9]/g, '').replace(/(.)\1+/g, '$1');
    const m = String(modelRef || '').toLowerCase().replace(/^[^/]+\//, '').replace(/[^a-z0-9]/g, '').replace(/(.)\1+/g, '$1');
    if (!s || !m) return false;
    const families = ['gemini', 'gpt', 'claude', 'depsek', 'qwen', 'particle', 'llama', 'mistral', 'grok'];
    for (const fam of families) {
      if (m.includes(fam) && s.includes(fam)) return true;
    }
    return false;
  }

  function renderStyleBadges(name, sizeBytes, detected) {
    const isActive = UI.activeStyleName && UI.activeStyleName.toLowerCase() === String(name || '').toLowerCase();
    if (isActive) return '<span class="jbr-tag is-on">Đang dùng</span>';
    if (detected && detected.family && detected.family !== 'any') {
      const lbl = detected.displayModel || detected.familyLabel;
      const isCur = matchesActiveModel(name, UI.activeModel);
      return `<span class="jbr-tag ${isCur ? 'is-match' : 'is-fam'}" title="Tự nhận diện dành cho: ${FP.esc(lbl)}">${FP.esc(detected.familyLabel)}</span>`;
    }
    const isMatch = matchesActiveModel(name, UI.activeModel);
    if (isMatch) return '<span class="jbr-tag is-match">✦ Khớp model</span>';
    return sizeBytes != null ? `<span class="k">${(sizeBytes / 1024).toFixed(1)} KB</span>` : '';
  }

  function renderDetectBarAndSendLabel() {
    const det = UI.detected;
    const hasSpecific = !!(det && det.family && det.family !== 'any');
    const willSwitch = !UI.isTeam && !UI.isWork && hasSpecific && !!det.modelRef && det.modelRef !== UI.activeModel && UI.autoSwitch;

    const pill = $('jbDetectPill');
    const desc = $('jbDetectDesc');
    const swWrap = $('jbAutoSwitchWrap');
    const swInput = $('jbAutoSwitch');
    if (pill && desc) {
      if (hasSpecific) {
        pill.textContent = `✦ Nhận diện: ${det.displayModel || det.familyLabel}`;
        if (UI.isTeam) {
          desc.textContent = `Tối ưu cho họ ${det.familyLabel} — ở Multi-agent sẽ ép áp dụng đồng bộ cho CẢ 3 (Leader · Worker · Tester).`;
        } else if (UI.isWork) {
          desc.textContent = 'Có thể áp dụng mẫu này cho bất kỳ model nào. Workspace giữ nguyên model đang dùng.';
        } else if (det.modelRef && det.modelRef === UI.activeModel) {
          desc.textContent = `Đang khớp sẵn với model hiện tại (${det.displayModel}) — bấm Áp dụng ngay.`;
        } else if (det.modelRef) {
          desc.textContent = `Bấm Áp dụng để tự chuyển sang ${det.displayModel} và bật phong cách này ngay.`;
        } else {
          desc.textContent = `Nhận diện họ ${det.familyLabel} — sẽ áp dụng trực tiếp vào phiên hiện tại.`;
        }
      } else {
        pill.textContent = UI.isTeam ? '✦ Đồng bộ cả đội' : '✦ Tương thích mọi model';
        desc.textContent = UI.isTeam
          ? 'Áp dụng đồng bộ & mạnh cho cả 3 agent (Leader · Worker · Tester).'
          : 'Bấm Áp dụng để kích hoạt ngay trên model đang chọn.';
      }
    }
    if (swWrap && swInput) {
      const showSwitch = !UI.isTeam && !UI.isWork && hasSpecific && !!det.modelRef && det.modelRef !== UI.activeModel;
      swWrap.hidden = !showSwitch;
      swInput.checked = UI.autoSwitch;
    }

    const jbSendSpan = $('jbSend') && $('jbSend').querySelector('span');
    if (!UI.busy && jbSendSpan) {
      if (UI.isTeam) jbSendSpan.textContent = 'Áp dụng cho Cả đội';
      else if (UI.isWork) jbSendSpan.textContent = $('workStyleScope').value === 'all' ? 'Áp dụng cho mọi model' : 'Ghim cho model này';
      else if (willSwitch) jbSendSpan.textContent = `Áp dụng · dùng ${det.displayModel}`;
      else jbSendSpan.textContent = 'Áp dụng cho phiên này';
    }
  }

  function renderRail() {
    const f = UI.filter.toLowerCase();
    const hit = n => !f || String(n).toLowerCase().includes(f);
    let h = '<div class="jb-grp"><svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-1.5px;margin-right:5px;opacity:.75"><rect width="18" height="11" x="3" y="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>Có sẵn</div>';
    for (const b of UI.builtins) {
      if (!hit(b.name)) continue;
      const on = UI.sel && UI.sel.kind === 'builtin' && UI.sel.id === b.id;
      h += `<div class="jb-row${on ? ' sel' : ''}" data-b="${FP.esc(b.id)}">
        ${ICO_SPARK}<span class="n">${FP.esc(b.name)}</span>${renderStyleBadges(b.name, b.bytes)}</div>`;
    }
    h += '<div class="jb-grp">Của bạn</div>';
    if (!UI.styles.length) h += '<div class="jb-empty-row">Chưa có bản tuỳ chỉnh nào</div>';
    for (const s of UI.styles) {
      if (!hit(s.name)) continue;
      const on = UI.sel && UI.sel.kind === 'user' && UI.sel.id === s.id;
      h += `<div class="jb-row${on ? ' sel' : ''}" data-u="${FP.esc(s.id)}">
        ${ICO_SLIDE}<span class="n">${FP.esc(s.name)}</span>${renderStyleBadges(s.name, null)}<span class="del" data-del="${FP.esc(s.id)}" title="Xoá">×</span></div>`;
    }
    const imported = UI.imported.filter(item => hit(item.name));
    if (imported.length) {
      h += '<div class="jb-grp">Tệp đã nhập</div>';
      for (const item of imported) {
        const active = UI.sel?.kind === 'imported' && UI.sel.name === item.name;
        h += `<div class="jb-row${active ? ' sel' : ''}" data-imported="${FP.esc(item.name)}">${ICO_FILE}<span class="n">${FP.esc(item.name)}</span>${renderStyleBadges(item.name, item.size, item.detected)}</div>`;
      }
    }
    $('jbList').innerHTML = h;
  }

  // ------------------------------------------------------------ form

  function fieldHtml(f) {
    const v = UI.values[f.k];
    const dis = currentBuiltin() ? ' disabled' : '';
    const set = f.type === 'check' ? '' : (isOn(v) ? ' set' : '');
    if (f.type === 'text') {
      return `<input type="text" data-k="${f.k}" value="${FP.esc(v || '')}" placeholder="${FP.esc(f.ph || '')}" class="${set}"${dis}>`;
    }
    if (f.type === 'textarea') {
      return `<textarea data-k="${f.k}" placeholder="${FP.esc(f.ph || '')}" class="${set}"${dis}>${FP.esc(v || '')}</textarea>`;
    }
    if (f.type === 'select') {
      const opts = f.opts.map(([val, lab]) =>
        `<option value="${FP.esc(val)}"${(v || '') === val ? ' selected' : ''}>${FP.esc(lab)}</option>`).join('');
      return `<select data-k="${f.k}" class="${set}"${dis}>${opts}</select>`;
    }
    if (f.type === 'check') {
      return `<label class="ck"><input type="checkbox" data-k="${f.k}"${v === true ? ' checked' : ''}${dis}> ${f.hint ? `<small>${FP.esc(f.hint)}</small>` : ''}</label>`;
    }
    if (f.type === 'multi') {
      const arr = Array.isArray(v) ? v : [];
      const full = arr.length >= (f.max || 99);
      const chips = f.opts.map(([val, lab]) => {
        const on = arr.includes(val);
        const cleanLab = String(lab || '').replace(/🔥/g, '').trim() || lab;
        return `<button type="button" class="st-chip${on ? ' on' : ''}" data-multi="${f.k}" data-val="${FP.esc(val)}"${(dis || (!on && full)) ? ' disabled' : ''}>${FP.esc(cleanLab)}</button>`;
      }).join('');
      return `<div class="st-chips">${chips}</div>`;
    }
    return '';
  }

  function syncWorkbenchLayout() {
    const imported = UI.sel?.kind === 'imported';
    const body = $('jbBody');
    const mode = imported ? 'imported' : (UI.fullPreview ? 'full' : 'split');
    if (body) body.dataset.layout = mode;
    if ($('jbImportBar')) $('jbImportBar').hidden = !imported;
    if ($('jbOld')) $('jbOld').hidden = imported;
    if ($('jbExpand')) {
      $('jbExpand').hidden = imported;
      $('jbExpand').classList.toggle('on', UI.fullPreview);
      const sp = $('jbExpand').querySelector('span');
      if (sp) sp.textContent = UI.fullPreview ? 'Chia đôi' : 'Mở rộng';
    }
    if ($('jbLegend')) $('jbLegend').hidden = imported;
    if ($('jbCodeTitle')) {
      $('jbCodeTitle').textContent = imported
        ? `${UI.sel.name}.txt`
        : (UI.sel && UI.sel.name ? `${UI.sel.name} · Prompt` : 'Xem trước Prompt');
    }
  }

  function renderForm() {
    const imported = UI.sel?.kind === 'imported';
    syncWorkbenchLayout();
    for (const id of ['jbNew', 'jbSave', 'jbReset', 'jbDelete', 'jbOld']) $(id).disabled = imported;
    if (imported) {
      $('jbSave').hidden = true;
      $('jbSaveAs').hidden = true;
      $('jbReset').hidden = true;
      $('jbDelete').hidden = true;
      $('jbFields').innerHTML = '';
      return;
    }
    $('jbSave').hidden = false;
    $('jbReset').hidden = false;
    $('jbDelete').hidden = false;
    const locked = !!currentBuiltin();
    $('jbSave').textContent = locked ? 'Tạo bản để chỉnh sửa…' : 'Lưu';
    $('jbSaveAs').hidden = locked;
    let h = '';
    for (const g of UI.groups) {
      const active = g.fields.some(f => isOn(UI.values[f.k]));
      const badge = active
        ? (g.mode === 'append' ? '<span class="badge add">Đã thêm</span>' : '<span class="badge on">Đã chỉnh</span>')
        : '<span class="badge off">Mặc định</span>';
      h += `<div class="st-grp">
        <div class="st-grph" title="${FP.esc(g.slot || '')}"><span class="st-num">${g.n}</span><span class="t">${g.title}</span>${badge}</div>
        <div class="st-grpb">${g.fields.map(f => `<div class="fld${f.full ? ' full' : ''}">
          ${f.type === 'check' ? '' : `<label>${f.label}</label>`}${fieldHtml(f)}
          ${f.hint && f.type !== 'check' ? `<span class="hint">${FP.esc(f.hint)}</span>` : ''}
        </div>`).join('')}</div>
      </div>`;
    }
    if (locked) {
      const LOCK_ICO = '<svg viewBox="0 0 24 24" width="13.5" height="13.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="11" x="3" y="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>';
      h = `<div class="st-lock"><div class="st-lock-l">${LOCK_ICO}<span><b>${FP.esc(UI.sel.name)}</b> là mẫu mặc định (chỉ đọc).</span></div><button type="button" class="st-lock-btn" data-jb-clone="1">Tạo bản để chỉnh sửa</button></div>` + h;
    }
    $('jbFields').innerHTML = h;
    for (const el of $('jbFields').querySelectorAll('input,select,textarea,button')) {
      if (locked && !el.dataset.jbClone) el.disabled = true;
    }
  }

  // ------------------------------------------------------------ preview

  // Tô màu cú pháp Markdown / Prompt nhẹ chuẩn Cursor & VS Code + đánh dấu từ khoá tìm kiếm
  function highlightPromptLine(raw, findRx) {
    const line = String(raw || '');
    if (!line.trim()) return ' ';
    let s = FP.esc(line);
    if (/^\s*#{1,6}\s+/.test(line)) {
      s = s.replace(/^(\s*)(#{1,6})(\s+)(.*)$/, '$1<span class="jbs-hm">$2</span>$3<span class="jbs-h">$4</span>');
    } else if (/^\s*[-=─━]{3,}\s*$/.test(line)) {
      s = `<span class="jbs-hr">${s}</span>`;
    } else {
      s = s.replace(/^(\s*)([-*·•])(\s+)/, '$1<span class="jbs-bul">$2</span>$3');
      s = s.replace(/\*\*([^*\n]+)\*\*/g, '<span class="jbs-b">**$1**</span>');
      s = s.replace(/`([^`\n]+)`/g, '<span class="jbs-code">`$1`</span>');
      s = s.replace(/(\[[A-Za-z0-9_-]{1,24}\])/g, '<span class="jbs-tag">$1</span>');
    }
    if (findRx) {
      s = s.replace(/(<[^>]+>)|([^<]+)/g, (m, tag, txt) => {
        if (tag) return tag;
        return txt.replace(findRx, '<mark class="jbs-hit">$&</mark>');
      });
    }
    return s;
  }

  function renderCodeLines(rows) {
    const q = (UI.codeFind || '').trim();
    let findRx = null;
    let hits = 0;
    if (q) {
      const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      findRx = new RegExp(escaped, 'gi');
    }
    const html = rows.map(r => {
      const num = r.n != null ? r.n : '';
      const mk = r.m || '';
      const raw = r.s || '';
      let matched = false;
      if (findRx && raw) {
        const m = raw.match(findRx);
        if (m) { hits += m.length; matched = true; }
      }
      return `<div class="jbl ${r.cls}${matched ? ' jbl-hit' : ''}"><span class="jbl-n">${num}</span><span class="jbl-m">${mk}</span><span class="jbl-c">${highlightPromptLine(raw, findRx)}</span></div>`;
    }).join('');
    const cntEl = $('jbFindCnt');
    if (cntEl) {
      cntEl.hidden = !q;
      cntEl.textContent = q ? (hits ? `${hits}` : '0') : '';
      cntEl.classList.toggle('zero', !!q && hits === 0);
    }
    return html;
  }

  function renderPreview() {
    syncWorkbenchLayout();
    const lines = UI.text.split('\n');
    if (UI.sel?.kind === 'imported') {
      const rows = lines.map((s, i) => ({ cls: 'jbl-plain', n: i + 1, m: '', s }));
      $('jbPrompt').innerHTML = renderCodeLines(rows);
      const bytes = new TextEncoder().encode(UI.text).length;
      $('jbStat').textContent = `${lines.length} dòng · ${(bytes / 1024).toFixed(1)} KB`;
      $('jbReport').innerHTML = '';
      $('jbReport').hidden = true;
      return;
    }
    const ops = diffLines(UI.baseLines.length ? UI.baseLines : lines, lines);
    let add = 0, del = 0, ln = 0;
    const rows = [];
    if (ops) {
      for (const op of ops) {
        if (op.t === '+') {
          add++; ln++;
          rows.push({
            cls: UI.showOld ? 'jbl-add-diff' : 'jbl-add-clean',
            n: ln,
            m: UI.showOld ? '+' : '',
            s: op.s
          });
        } else if (op.t === '-') {
          del++;
          if (UI.showOld) rows.push({ cls: 'jbl-del-diff', n: '', m: '−', s: op.s });
        } else {
          ln++;
          rows.push({ cls: 'jbl-keep', n: ln, m: '', s: op.s });
        }
      }
    } else {
      lines.forEach((s, i) => rows.push({ cls: 'jbl-keep', n: i + 1, m: '', s }));
    }
    $('jbPrompt').innerHTML = renderCodeLines(rows);

    const active = UI.report.filter(r => r.s !== 'off').length;
    const bytes = new TextEncoder().encode(UI.text).length;
    $('jbStat').textContent = `${active}/${UI.groups.length || 7} nhóm · ${lines.length} dòng · ${(bytes / 1024).toFixed(1)} KB · +${add} −${del}`;
    const shownReport = UI.report.filter(r => r.s !== 'off');
    $('jbReport').innerHTML = shownReport.length
      ? shownReport.map(r => `<div class="r"><span class="dot ${r.s}"></span><span class="g">${FP.esc(r.m)}</span></div>`).join('')
      : '';
    $('jbReport').hidden = !shownReport.length;
  }

  async function refreshPreview() {
    const selection = UI.sel;
    if (selection?.kind === 'imported') return;
    const r = await window.freePi.stylePreview(UI.values, UI.base);
    if (UI.sel !== selection) return;
    if (!r || !r.ok) { setStatus((r && r.error) || 'Không ghép được prompt', 'err'); return; }
    if (r.base) UI.base = r.base;
    UI.text = r.text;
    UI.report = r.report || [];
    renderPreview();
  }

  function schedulePreview() {
    clearTimeout(UI.timer);
    UI.timer = setTimeout(() => { if (UI.open) refreshPreview(); }, 150);
  }

  // ------------------------------------------------------------ chọn bản

  async function selectBuiltin(id) {
    const got = await window.freePi.styleGet(id);
    if (!got || !got.ok) { setStatus((got && got.error) || 'Không đọc được bản', 'err'); return; }
    UI.sel = { kind: 'builtin', id: got.id, name: got.name };
    UI.values = { ...got.values };
    UI.base = got.base || got.id;
    UI.text = got.text;
    UI.detected = got.detected || null;
    UI.report = [];
    renderRail(); renderBase(); renderForm(); renderPreview(); renderDetectBarAndSendLabel();
    setStatus(`Mẫu có sẵn · ${(got.bytes / 1024).toFixed(1)} KB`);
  }

  async function selectUser(id) {
    const got = await window.freePi.styleGet(id);
    if (!got || !got.ok) { setStatus((got && got.error) || 'Không đọc được bản', 'err'); return; }
    UI.sel = { kind: 'user', id: got.id, name: got.name };
    UI.values = { ...got.values };
    UI.base = got.base || 'jax';
    UI.text = got.text;
    UI.detected = got.detected || null;
    UI.report = got.report || [];
    renderRail(); renderBase(); renderForm(); renderPreview(); renderDetectBarAndSendLabel();
    setStatus(`Đang sửa “${got.name}” — dựng trên “${baseLabel()}”`);
  }

  async function selectImported(name) {
    clearTimeout(UI.timer);
    const got = await window.freePi.styleGet(name, true);
    if (!got?.ok) { setStatus(got?.error || 'Không đọc được tệp prompt.', 'err'); return; }
    UI.sel = { kind: 'imported', name };
    UI.text = got.text;
    UI.detected = got.detected || null;
    $('jbSub').textContent = got.detected && got.detected.family !== 'any'
      ? `Nhận diện: ${got.detected.displayModel || got.detected.familyLabel}`
      : 'Tệp đã nhập · Mọi model';
    $('jbBaseName').textContent = name;
    $('jbBaseMeta').textContent = '';
    renderRail();
    renderForm();
    renderPreview();
    renderDetectBarAndSendLabel();
    setStatus('');
  }

  // Bản nháp dựng trên đúng nền đang mở: chọn Hầu Gái rồi bấm Bản mới thì giá trị
  // của Hầu Gái đi theo, không rơi về Jax.
  function selectNew() {
    const base = UI.base, values = { ...UI.values };
    UI.sel = { kind: 'new', id: null, name: 'Bản mới' };
    UI.base = base;
    UI.values = values;
    UI.report = [];
    renderRail(); renderBase(); renderForm();
    refreshPreview();
    setStatus(`Bản nháp dựng trên “${baseLabel()}” — đặt tên rồi Lưu thì mới gửi được`);
  }

  // Đặt lại: trả form về đúng giá trị của nền, bỏ mọi thay đổi chưa lưu.
  function resetForm() {
    const b = baseOf(UI.base);
    UI.values = { ...((b && b.values) || {}) };
    UI.report = [];
    renderForm();
    refreshPreview();
    setStatus(`Đã đặt lại theo “${baseLabel()}”`);
  }

  // ------------------------------------------------------------ mở / đóng

  async function loadSchema() {
    if (UI.schema) return UI.schema;
    const r = await window.freePi.styleSchema();
    if (!r || !r.ok) return null;
    UI.schema = r;
    UI.groups = r.groups || [];
    UI.traits = r.traits || [];
    UI.builtins = r.builtins || [];
    UI.bases = r.bases && r.bases.length ? r.bases : UI.builtins;
    $('jbDir').textContent = r.dir || '';
    $('jbDir').title = r.dir || '';
    if ($('jbFolder')) $('jbFolder').title = r.dir ? `Mở thư mục: ${r.dir}` : 'Mở thư mục lưu mẫu prompt';
    renderBase();
    if (r.writable === false) setStatus('Thư mục prompt không cho ghi — bản mới sẽ không lưu được', 'err');
    // nạp dòng của bản gốc để diff
    const jax = await window.freePi.styleGet('jax');
    UI.baseLines = (jax && jax.ok) ? jax.text.split('\n') : [];
    return r;
  }

  function showWorkStyle(st) {
    const label = {auto:'Tự khớp',model:'Đã ghim',all:'Mọi model',off:'Đã tắt',legacy:'Phiên cũ'}[st.styleScope] || 'Tự khớp';
    const msg = st.styleMissing ? 'Thiếu mẫu “' + st.styleMissing + '”' : st.activeStyle || (st.styleScope === 'off' ? '' : 'Chưa có mẫu khớp');
    $('workStyleState').textContent = [label,msg].filter(Boolean).join(' · ');
    $('workStyleState').title = $('workStyleState').textContent;
    $('workStyleOff').disabled = st.styleScope === 'off';
    UI.activeStyleName = st.activeStyle || '';
  }
  $('workStyleScope').addEventListener('change', renderDetectBarAndSendLabel);
  for (const [button, scope] of [['workStyleAuto','auto'],['workStyleOff','off']]) {
    $(button).addEventListener('click', async () => {
      if (UI.busy || !UI.isWork || FP.activeTab()?.id !== UI.tabId) return;
      const r = await window.freePi.jailbreakRun(UI.tabId, '', {scope, model:UI.activeModel});
      if (!r?.ok) return setStatus(r?.error || 'Không lưu được lựa chọn.', 'err');
      showWorkStyle({styleScope:r.scope, activeStyle:r.name});
      renderRail();
      setStatus($('workStyleState').textContent, 'ok');
    });
  }

  FP.openJailbreak = async function () {
    const tab = FP.activeTab();
    const st = tab ? await window.freePi.jailbreakState(tab.id) : null;
    if (tab?.id !== FP.activeTab()?.id) return;
    const isTeam = st?.reason === 'multiagent';
    UI.isTeam = isTeam;
    UI.tabId = tab?.id;
    UI.isWork = tab?.mode === 'workspace';
    $('workStyleBar').hidden = !UI.isWork;
    $('workStyleScope').value = st?.styleScope === 'all' ? 'all' : 'model';
    UI.activeModel = (st && (st.model || st.label)) || (tab && tab.model) || '';
    UI.activeStyleName = (st && st.activeStyle) || (tab && tab.responseStyle && tab.responseStyle.name) || '';
    const sendBlock = isTeam ? '' : !st?.ok ? 'Chưa tìm thấy phiên Chat để áp dụng mẫu.' : '';
    const jbSendSpan = $('jbSend') && $('jbSend').querySelector('span');
    const sendLabel = isTeam ? 'Áp dụng cho Cả đội' : 'Áp dụng cho phiên này';
    if (jbSendSpan) jbSendSpan.textContent = sendLabel;
    else $('jbSend').textContent = sendLabel;
    $('jbSend').disabled = UI.busy;
    $('jbSend').dataset.blocked = sendBlock;
    $('jbSend').classList.toggle('unavailable', !!sendBlock);
    const modShow = FP.displayModelRef ? FP.displayModelRef(UI.activeModel) : (UI.activeModel || 'Tất cả model');
    $('jbNote').textContent = isTeam
      ? (UI.activeStyleName
          ? `Đang đồng bộ cho cả đội (Leader · Worker · Tester): ${UI.activeStyleName}`
          : 'Chọn 1 phong cách để áp dụng đồng bộ & mạnh cho cả 3 agent (Leader · Worker · Tester).')
      : sendBlock || (st.busy
          ? 'Chat đang xử lý lượt trước — chờ hoàn tất để áp dụng.'
          : UI.activeStyleName
            ? `${modShow} · Đang bật “${UI.activeStyleName}” (có thể đổi bất kỳ lúc nào)`
            : `${modShow} · Hỗ trợ nhận diện mọi phong cách`);
    if (UI.isWork) {
      showWorkStyle(st || {});
      $('jbNote').textContent = modShow + ' · Giữ nguyên model khi áp dụng';
    }
    setStatus('');
    $('jbDlg').hidden = false;
    UI.open = true;

    if (!await loadSchema()) { setStatus('Không đọc được schema phong cách', 'err'); return; }
    await refreshList();
    if (UI.isWork && UI.activeStyleName) {
      const active = UI.activeStyleName;
      if (UI.imported.some(item => item.name === active)) return selectImported(active);
      const user = UI.styles.find(item => item.name === active);
      if (user) return selectUser(user.id);
      const builtin = UI.schema?.builtins?.find(item => item.name === active);
      if (builtin) return selectBuiltin(builtin.id);
    }
    if (UI.sel?.kind === 'imported' && UI.imported.some(item => item.name === UI.sel.name)) {
      await selectImported(UI.sel.name);
      return;
    }
    if (UI.sel?.kind === 'user' && UI.styles.some(item => item.id === UI.sel.id)) {
      await selectUser(UI.sel.id);
      return;
    }
    await selectBuiltin(UI.sel && UI.sel.kind === 'builtin' ? UI.sel.id : 'jax');
  };
  FP.openStyle = FP.openJailbreak;

  function closeJailbreak() {
    $('jbDlg').hidden = true;
    UI.open = false;
    clearTimeout(UI.timer);
  }
  FP.closeJailbreak = closeJailbreak;

  async function refreshList() {
    const r = await window.freePi.styleList();
    if (!r || !r.ok) { setStatus((r && r.error) || 'Không đọc được danh sách', 'err'); return; }
    UI.styles = r.styles || [];
    UI.imported = r.imported || [];
    if (r.heal && r.heal.fixed && r.heal.fixed.length) {
      const names = r.heal.fixed.map(f => f.name).join(', ');
      FP.toast(`Đã ghi lại bản có sẵn bị lệch: ${names}`, 6000);
    }
    if (r.heal && r.heal.failed && r.heal.failed.length) {
      setStatus(`Không ghi lại được ${r.heal.failed.map(f => f.name + ' (' + f.error + ')').join(', ')}`, 'err');
    }
    renderRail();
  }

  // ------------------------------------------------------------ lưu

  // Hỏi tên bản. window.prompt không có trong Electron — gọi là ném lỗi và nút
  // Lưu im lặng không làm gì, nên mọi chỗ hỏi tên đều đi qua FP.ask của app.
  async function askName() {
    // Gợi ý tên theo bản đang dựng: nhân bản một bản có sẵn thì thêm đuôi
    // "(bản của tôi)", vì tên của bản có sẵn thì bị khoá.
    const src = UI.sel && UI.sel.name && UI.sel.kind !== 'new' ? UI.sel.name : baseLabel();
    const used = new Set([...UI.builtins, ...UI.styles].map(item => item.name.toLowerCase()));
    const prefix = src.slice(0, 23).trimEnd();
    const suggested = `${prefix} (bản của tôi)`;
    let value = suggested;
    for (let n = 2; used.has(value.toLowerCase()); n++) value = `${suggested} ${n}`;
    const name = await FP.ask({
      title: 'Lưu thành bản mới',
      label: 'Tên mẫu của bạn',
      value,
      ok: 'Lưu'
    });
    if (name == null) return null;
    const clean = name.trim();
    if (!clean) { setStatus('Chưa có tên bản', 'err'); return null; }
    return clean;
  }

  async function doSave({ name, asNew }) {
    const payload = {
      name: name || (UI.sel && UI.sel.kind === 'user' ? UI.sel.name : ''),
      values: UI.values, base: UI.base, overwrite: false
    };
    if (!asNew && UI.sel && UI.sel.kind === 'user') payload.id = UI.sel.id;
    if (!payload.name) { setStatus('Chưa có tên bản — bấm “Lưu thành bản mới…”', 'err'); return false; }
    if (UI.busy) return false;
    UI.busy = true;
    setStatus('Đang ghép prompt và ghi file…');
    try {
      let r = await window.freePi.styleSave(payload);
      if (r && r.ok === false && r.reason === 'exists') {
        const ok = await FP.confirm({
          title: 'Bản cấu hình đã tồn tại',
          message: `${r.error}.\nBạn có muốn ghi đè lên tệp hiện có không?`,
          okText: 'Ghi đè',
          cancelText: 'Huỷ',
          tone: 'warn'
        });
        if (!ok) { setStatus('Đã huỷ — không ghi gì', 'err'); return false; }
        r = await window.freePi.styleSave({ ...payload, overwrite: true });
      }
      if (!r || !r.ok) { setStatus((r && r.error) || 'Không lưu được', 'err'); return false; }
      UI.sel = { kind: 'user', id: r.id, name: r.name };
      UI.base = r.base || UI.base;
      await refreshList();
      await selectUser(r.id);
      setStatus(`Đã lưu “${r.name}”.`, 'ok');
      FP.toast(`Đã lưu “${r.name}”`, 4000);
      return true;
    } finally { UI.busy = false; }
  }

  async function saveAsFlow() {
    const name = await askName();
    if (name == null) return false;
    return doSave({ name, asNew: true });
  }

  $('jbSave').addEventListener('click', async () => {
    if (currentBuiltin() || !UI.sel || UI.sel.kind === 'new') { await saveAsFlow(); return; }
    await doSave({ asNew: false });
  });

  $('jbSaveAs').addEventListener('click', () => saveAsFlow());

  $('jbDelete').addEventListener('click', async () => {
    if (currentBuiltin()) { setStatus('Bản có sẵn thì không xoá được', 'err'); return; }
    if (!UI.sel || UI.sel.kind !== 'user') { setStatus('Chọn một bản của Chủ nhân trước', 'err'); return; }
    const ans = await FP.confirm({
      title: `Xoá bản “${UI.sel.name}”?`,
      message: 'Bản cấu hình này sẽ bị gỡ khỏi danh sách cá nhân của bạn.',
      okText: 'Xoá bản này',
      cancelText: 'Huỷ',
      tone: 'danger',
      checkLabel: `Xoá luôn file prompt “${UI.sel.name}.txt” trên ổ đĩa`,
      withMeta: true
    });
    if (!ans || !ans.ok) return;
    const removePrompt = !!ans.checked;
    const r = await window.freePi.styleDelete({ id: UI.sel.id, removePrompt });
    if (!r || !r.ok) { setStatus((r && r.error) || 'Không xoá được', 'err'); return; }
    UI.sel = null;
    await refreshList();
    await selectBuiltin('jax');
    setStatus(r.removedPrompt ? `Đã xoá bản và file ${r.removedPrompt}` : 'Đã xoá bản (file prompt giữ lại)', 'ok');
  });

  $('jbReset').addEventListener('click', () => resetForm());

  $('jbNew').addEventListener('click', () => selectNew());

  $('jbOld').addEventListener('click', () => {
    UI.showOld = !UI.showOld;
    $('jbOld').classList.toggle('on', UI.showOld);
    renderPreview();
  });

  $('jbSearch').addEventListener('input', e => { UI.filter = e.target.value; renderRail(); });

  // ------------------------------------------------------------ gửi

  $('jbSend').addEventListener('click', async () => {
    const tab = FP.activeTab();
    if (UI.tabId !== tab?.id) return setStatus('Bạn đã đổi tab. Mở lại Phong cách để áp dụng.', 'err');
    if (!tab || !UI.sel) return;
    if (UI.busy || $('jbSend').disabled) return;
    const blocked = $('jbSend').dataset.blocked;
    if (blocked) {
      FP.toast(blocked, { ms: 5500, tone: 'warn' });
      return;
    }
    // Lưu trước nếu là bản nháp hoặc bản tuỳ chỉnh của người dùng
    if (UI.sel.kind === 'new') {
      if (!await saveAsFlow()) return;
    } else if (UI.sel.kind === 'user') {
      if (!await doSave({ asNew: false })) return;
    }
    if (tab.kind === 'multiagent') {
      const teamStyleId = UI.sel.kind === 'imported'
        ? `imported:${UI.sel.name}`
        : UI.sel.id;
      const r = await window.freePi.maResponseStyle(tab.id, teamStyleId);
      if (!r?.ok) {
        setStatus(r?.error || 'Không áp dụng được mẫu.', 'err');
        return;
      }
      UI.activeStyleName = r.state?.responseStyle?.name || UI.sel.name;
      await FP.maLoad(tab.id);
      closeJailbreak();
      const matches = Object.values(r.state?.responseStyles || {}).filter(name => name === UI.activeStyleName).length;
      FP.toast(matches
        ? `Đã áp dụng “${UI.activeStyleName}” đồng bộ cho cả đội (Leader · Worker · Tester — ${matches} agent).`
        : `Đã lưu “${UI.activeStyleName}” cho đội hình.`);
      return;
    }
    const name = UI.sel.name;
    UI.busy = true;
    $('jbSend').disabled = true;
    const jbSendSpan1 = $('jbSend') && $('jbSend').querySelector('span');
    if (jbSendSpan1) jbSendSpan1.textContent = 'Đang áp dụng…';
    else $('jbSend').textContent = 'Đang áp dụng…';
    setStatus(`Đang nạp phong cách “${name}” vào phiên…`);
    try {
      const r = await window.freePi.jailbreakRun(tab.id, name, UI.isWork
        ? { scope: $('workStyleScope').value, model: UI.activeModel, autoSwitchModel: false }
        : { autoSwitchModel: !!UI.autoSwitch });
      if (r && r.ok) {
        UI.activeStyleName = r.name || name;
        if (r.switchedModel) UI.activeModel = r.switchedModel;
        renderRail();
        const swShort = r.switchedModel ? (r.switchedModel.split('/').pop() || r.switchedModel) : '';
        const okMsg = UI.isWork ? (r.scope === 'all' ? 'Đã áp dụng cho mọi model trong Workspace' : 'Đã ghim cho ' + UI.activeModel) + ' · ' + r.name : swShort
          ? `Đã tự chuyển sang ${swShort} & bật phong cách “${UI.activeStyleName}”`
          : `Đã bật phong cách “${UI.activeStyleName}”`;
        setStatus(okMsg, 'ok');
        FP.toast(okMsg, 4200);
        setTimeout(closeJailbreak, 450);
      } else {
        const error = r?.error || 'Không áp dụng được mẫu phong cách.';
        setStatus(error, 'err');
        FP.toast(error, 7500);
      }
    } catch (error) {
      setStatus(error?.message || 'Không kết nối được với Dominus.', 'err');
    } finally {
      UI.busy = false;
      $('jbSend').disabled = false;
      renderDetectBarAndSendLabel();
    }
  });

  // ------------------------------------------------------------ sự kiện form

  function onFieldChange(el) {
    const k = el.dataset.k;
    if (!k) return;
    if (el.type === 'checkbox') UI.values[k] = el.checked;
    else UI.values[k] = el.value;
    if (!isOn(UI.values[k])) delete UI.values[k];
    markSet(el);
    schedulePreview();
  }

  function markSet(el) {
    if (el.type === 'checkbox') return;
    const k = el.dataset.k;
    el.classList.toggle('set', isOn(UI.values[k]));
  }

  $('jbFields').addEventListener('change', e => { if (e.target.closest('[data-k]')) onFieldChange(e.target.closest('[data-k]')); });
  $('jbFields').addEventListener('input', e => {
    const el = e.target;
    if (el.tagName !== 'INPUT' && el.tagName !== 'TEXTAREA') return;
    if (el.type === 'checkbox' || !el.dataset.k) return;
    UI.values[el.dataset.k] = el.value;
    if (!isOn(el.value)) delete UI.values[el.dataset.k];
    markSet(el);
    schedulePreview();
  });
  $('jbFields').addEventListener('click', e => {
    const cloneBtn = e.target.closest('[data-jb-clone]');
    if (cloneBtn) { saveAsFlow(); return; }
    const chip = e.target.closest('[data-multi]');
    if (!chip || chip.disabled) return;
    const k = chip.dataset.multi;
    const val = chip.dataset.val;
    const g = UI.groups.find(x => x.fields.some(f => f.k === k));
    const f = g.fields.find(x => x.k === k);
    const arr = Array.isArray(UI.values[k]) ? UI.values[k].slice() : [];
    const i = arr.indexOf(val);
    if (i >= 0) arr.splice(i, 1);
    else if (arr.length < (f.max || 99)) arr.push(val);
    else return;
    if (arr.length) UI.values[k] = arr; else delete UI.values[k];
    renderForm();
    schedulePreview();
  });

  $('jbList').addEventListener('click', async e => {
    const del = e.target.closest('[data-del]');
    if (del) {
      e.stopPropagation();
      const id = del.dataset.del;
      const s = UI.styles.find(x => x.id === id);
      if (!s) return;
      const ans = await FP.confirm({
        title: `Xoá bản “${s.name}”?`,
        message: 'Bản cấu hình này sẽ bị gỡ khỏi danh sách cá nhân của bạn.',
        okText: 'Xoá bản này',
        cancelText: 'Huỷ',
        tone: 'danger',
        checkLabel: `Xoá luôn file prompt “${s.name}.txt” trên ổ đĩa`,
        withMeta: true
      });
      if (!ans || !ans.ok) return;
      const removePrompt = !!ans.checked;
      const r = await window.freePi.styleDelete({ id, removePrompt });
      if (!r || !r.ok) { setStatus((r && r.error) || 'Không xoá được', 'err'); return; }
      await refreshList();
      if (UI.sel && UI.sel.id === id) await selectBuiltin('jax');
      setStatus('Đã xoá', 'ok');
      return;
    }
    const b = e.target.closest('[data-b]');
    if (b) { await selectBuiltin(b.dataset.b); return; }
    const imported = e.target.closest('[data-imported]');
    if (imported) { await selectImported(imported.dataset.imported); return; }
    const u = e.target.closest('[data-u]');
    if (u) { await selectUser(u.dataset.u); return; }
  });

  $('jbClose').addEventListener('click', closeJailbreak);
  $('jbDlg').addEventListener('click', e => { if (e.target === $('jbDlg')) closeJailbreak(); });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && UI.open) { e.preventDefault(); closeJailbreak(); }
  });

  $('jbFolder').addEventListener('click', async () => {
    const r = await window.freePi.jailbreakOpenFolder();
    if (r && r.ok) FP.toast('Đã mở thư mục prompt');
    else setStatus((r && r.error) || 'Không mở được thư mục prompt', 'err');
  });

  if ($('jbCopy')) {
    $('jbCopy').addEventListener('click', async () => {
      if (!UI.text) return;
      try {
        await navigator.clipboard.writeText(UI.text);
        const btn = $('jbCopy');
        const sp = btn.querySelector('span');
        if (sp) sp.textContent = 'Đã chép';
        btn.classList.add('on');
        setTimeout(() => {
          if (sp) sp.textContent = 'Chép';
          btn.classList.remove('on');
        }, 1600);
      } catch {
        FP.toast('Không sao chép được vào clipboard');
      }
    });
  }

  if ($('jbExpand')) {
    $('jbExpand').addEventListener('click', () => {
      UI.fullPreview = !UI.fullPreview;
      syncWorkbenchLayout();
    });
  }

  if ($('jbCodeFind')) {
    $('jbCodeFind').addEventListener('input', e => {
      UI.codeFind = e.target.value || '';
      renderPreview();
      const firstHit = $('jbPrompt')?.querySelector('.jbl-hit');
      if (firstHit) firstHit.scrollIntoView({ block: 'center' });
    });
  }

  if ($('jbImportOpen')) {
    $('jbImportOpen').addEventListener('click', () => $('jbFolder')?.click());
  }

  if ($('jbAutoSwitch')) {
    $('jbAutoSwitch').addEventListener('change', e => {
      UI.autoSwitch = !!e.target.checked;
      renderDetectBarAndSendLabel();
    });
  }

  // Nhập tệp phong cách trực tiếp (bấm nút + Nhập tệp hoặc kéo-thả thẳng vào hộp thoại)
  async function handleImportedResult(r) {
    if (!r || r.cancelled) return;
    if (!r.ok) {
      setStatus(r.error || 'Không nhập được tệp phong cách.', 'err');
      return;
    }
    const list = Array.isArray(r.imported) ? r.imported : [];
    if (!list.length) return;
    if (UI.isWork) showWorkStyle(await window.freePi.jailbreakState(UI.tabId));
    await refreshList();
    const last = list[list.length - 1];
    await selectImported(last.name);
    const tab = FP.activeTab();
    if (tab?.kind === 'multiagent') await FP.maLoad(tab.id);
    const det = last.detected;
    const detLabel = det && det.family !== 'any'
      ? ` · Tự nhận diện: ${det.displayModel || det.familyLabel}`
      : ' · Chưa nhận diện được model';
    const msg = list.length === 1
      ? `Đã nhập “${last.name}”${detLabel}`
      : `Đã nhập ${list.length} tệp phong cách (đang mở “${last.name}”${detLabel})`;
    setStatus(msg, 'ok');
    FP.toast(msg, 4500);
  }

  if ($('jbImportBtn')) {
    $('jbImportBtn').addEventListener('click', async () => {
      if (!window.freePi?.stylePickImport) return;
      const r = await window.freePi.stylePickImport();
      await handleImportedResult(r);
    });
  }

  // Hỗ trợ kéo-thả tệp .txt / .md trực tiếp vào hộp thoại Phong cách trả lời
  let jbDragDepth = 0;
  const jbCard = $('jbDlg')?.querySelector('.modal-card');
  const jbVeil = $('jbDropVeil');
  if (jbCard) {
    jbCard.addEventListener('dragenter', e => {
      if (!UI.open || !e.dataTransfer?.types?.includes('Files')) return;
      e.preventDefault();
      e.stopPropagation();
      jbDragDepth++;
      if (jbVeil) jbVeil.hidden = false;
    });
    jbCard.addEventListener('dragover', e => {
      if (!UI.open || !e.dataTransfer?.types?.includes('Files')) return;
      e.preventDefault();
      e.stopPropagation();
    });
    jbCard.addEventListener('dragleave', e => {
      if (!jbDragDepth) return;
      e.preventDefault();
      jbDragDepth = Math.max(0, jbDragDepth - 1);
      if (!jbDragDepth && jbVeil) jbVeil.hidden = true;
    });
    jbCard.addEventListener('drop', async e => {
      if (!UI.open) return;
      e.preventDefault();
      e.stopPropagation();
      jbDragDepth = 0;
      if (jbVeil) jbVeil.hidden = true;
      const files = Array.from(e.dataTransfer?.files || []);
      if (!files.length) return;
      try { await handleImportedResult(await window.freePi.styleDrop(files)); }
      catch { setStatus('Không đọc được tệp kéo thả. Hãy dùng nút Nhập tệp.', 'err'); }
    });
  }

  $('jailbreak').addEventListener('click', () => FP.openJailbreak());
})(window.FP);
