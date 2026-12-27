// Renderer — Generative UI Cards trong khung Chat (Choices · Metrics · Checklist · Compare · Steps · Live Theme Card).
//
// An toàn tuyệt đối (không dùng eval / inline script):
//   · Mọi nội dung JSON từ block ```dominus-ui đều được escape qua FP.esc()
//   · Tương tác click uỷ quyền hoàn toàn qua FP.bindGenUiEvents(chatEl)
//   · Hỗ trợ lệnh nhanh trong ô chat: `/ui <mô tả giao diện>` và `/ui-demo`
window.FP = window.FP || {};

(function (FP) {
  const esc = s => (typeof FP.esc === 'function'
    ? FP.esc(s)
    : String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'));

  const escAttr = s => esc(s).replace(/"/g, '&quot;');

  const ICO = {
    brand: '<img src="build/icon.png" alt="Dominus" class="dom-logo-img" draggable="false">',
    spark: '<svg viewBox="0 0 24 24" width="13.5" height="13.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z"/></svg>',
    check: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>',
    arrow: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></svg>',
    bar: '<svg viewBox="0 0 24 24" width="13.5" height="13.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3v18h18"/><rect x="7" y="10" width="3" height="7" rx="1"/><rect x="12" y="6" width="3" height="11" rx="1"/><rect x="17" y="13" width="3" height="4" rx="1"/></svg>',
    list: '<svg viewBox="0 0 24 24" width="13.5" height="13.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="6" height="6" rx="1.2"/><path d="m3 17 2 2 4-4"/><path d="M13 6h8"/><path d="M13 12h8"/><path d="M13 18h8"/></svg>',
    compare: '<svg viewBox="0 0 24 24" width="13.5" height="13.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="7" height="16" rx="1.8"/><rect x="14" y="4" width="7" height="16" rx="1.8"/></svg>',
    flow: '<svg viewBox="0 0 24 24" width="13.5" height="13.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="5" cy="12" r="2.5"/><circle cx="19" cy="12" r="2.5"/><path d="M7.5 12h9"/><path d="m13.5 9 3 3-3 3"/></svg>',
    palette: '<svg viewBox="0 0 24 24" width="13.5" height="13.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="13.5" cy="6.5" r=".5" fill="currentColor"/><circle cx="17.5" cy="10.5" r=".5" fill="currentColor"/><circle cx="8.5" cy="7.5" r=".5" fill="currentColor"/><circle cx="6.5" cy="12.5" r=".5" fill="currentColor"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z"/></svg>',
    play: '<svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg>'
  };

  function safeParseJson(raw) {
    const cleaned = String(raw || '').trim()
      .replace(/,\s*([}\]])/g, '$1');
    if (!cleaned) return null;
    try {
      return JSON.parse(cleaned);
    } catch {
      return null;
    }
  }

  function cardHead(icon, eyebrow, title, subtitle, badge, isBrand = false) {
    const sub = subtitle ? `<div class="gui-sub">${esc(subtitle)}</div>` : '';
    const bd = badge ? `<span class="gui-badge">${esc(badge)}</span>` : '';
    return `<div class="gui-head">
      <div class="gui-head-l">
        <span class="gui-ico${isBrand ? ' dom-logo-badge' : ''}" aria-hidden="true">${icon}</span>
        <div class="gui-titles">
          <div class="gui-eyebrow">${esc(eyebrow)}</div>
          <div class="gui-title">${esc(title)}</div>
          ${sub}
        </div>
      </div>
      ${bd}
    </div>`;
  }

  function renderChoices(data) {
    const items = Array.isArray(data.items) ? data.items.slice(0, 8) : [];
    if (!items.length) return '';
    const cards = items.map((it, i) => {
      const title = String(it.title || it.label || `Phương án ${i + 1}`);
      const desc = String(it.desc || it.description || '');
      const tag = String(it.tag || (it.recommended ? 'Đề xuất' : ''));
      const prompt = String(it.prompt || `Tôi chọn phương án: ${title}`);
      return `<button type="button" class="gui-choice${it.recommended ? ' is-rec' : ''}" data-gui-send="${escAttr(prompt)}" data-gui-choice-item="1">
        <div class="gui-choice-top">
          <span class="gui-choice-nm">${esc(title)}</span>
          ${tag ? `<span class="gui-tag${it.recommended ? ' rec' : ''}">${esc(tag)}</span>` : ''}
        </div>
        ${desc ? `<div class="gui-choice-desc">${esc(desc)}</div>` : ''}
        <span class="gui-choice-cta"><span>Chọn phương án</span>${ICO.arrow}</span>
      </button>`;
    }).join('');

    return `<div class="gui-card gui-choices">
      ${cardHead(ICO.brand, 'THẺ LỰA CHỌN TƯƠNG TÁC', data.title || 'Chọn hướng triển khai', data.subtitle, `${items.length} tuỳ chọn`, true)}
      <div class="gui-choice-grid">${cards}</div>
    </div>`;
  }

  function renderMetrics(data) {
    const kpis = Array.isArray(data.kpis) ? data.kpis.slice(0, 6) : [];
    const bars = Array.isArray(data.bars) ? data.bars.slice(0, 10) : [];
    if (!kpis.length && !bars.length) return '';

    const kpiHtml = kpis.length
      ? `<div class="gui-kpi-grid">${kpis.map(k => {
        const tone = /^(ok|good|up|success)$/.test(String(k.tone || '')) ? 'ok'
          : /^(warn|amber)$/.test(String(k.tone || '')) ? 'warn'
          : /^(err|bad|down|danger)$/.test(String(k.tone || '')) ? 'err' : 'accent';
        const delta = k.delta ? `<span class="gui-kpi-delta t-${tone}">${esc(k.delta)}</span>` : '';
        return `<div class="gui-kpi t-${tone}">
          <div class="gui-kpi-lb">${esc(k.label || '')}</div>
          <div class="gui-kpi-val">${esc(k.value ?? '—')}</div>
          ${delta}
        </div>`;
      }).join('')}</div>`
      : '';

    let barsHtml = '';
    if (bars.length) {
      const autoMax = Math.max(1, ...bars.map(b => Number(b.max || b.value) || 0));
      barsHtml = `<div class="gui-bars">${bars.map((b, idx) => {
        const v = Number(b.value) || 0;
        const m = Number(b.max) || autoMax;
        const pct = Math.max(3, Math.min(100, Math.round((v / Math.max(1e-6, m)) * 100)));
        const tone = String(b.tone || ['accent', 'info', 'ok', 'warn', 'rose'][idx % 5]);
        const unit = b.unit ? ` ${b.unit}` : '';
        return `<div class="gui-bar-row">
          <div class="gui-bar-meta">
            <span class="gui-bar-lb">${esc(b.label || '')}</span>
            <span class="gui-bar-val">${esc(String(b.display != null ? b.display : `${v}${unit}`))}</span>
          </div>
          <div class="gui-bar-track"><span class="gui-bar-fill t-${escAttr(tone)}" style="width:${pct}%"></span></div>
        </div>`;
      }).join('')}</div>`;
    }

    return `<div class="gui-card gui-metrics">
      ${cardHead(ICO.bar, 'CHỈ SỐ & BIỂU ĐỒ TRỰC QUAN', data.title || 'Tổng quan hiệu năng', data.subtitle, data.badge || '')}
      ${kpiHtml}
      ${barsHtml}
    </div>`;
  }

  function renderChecklist(data) {
    const items = Array.isArray(data.items) ? data.items.slice(0, 14) : [];
    if (!items.length) return '';
    const doneCount = items.filter(it => !!it.done).length;
    const pct = Math.round((doneCount / items.length) * 100);
    const rows = items.map((it, idx) => {
      const checked = !!it.done;
      const text = String(it.text || it.title || `Hạng mục ${idx + 1}`);
      const note = it.note ? `<span class="gui-chk-note">${esc(it.note)}</span>` : '';
      const tag = it.tag ? `<span class="gui-tag">${esc(it.tag)}</span>` : '';
      return `<label class="gui-chk-row${checked ? ' is-done' : ''}" data-gui-chk-row="1">
        <input type="checkbox" class="gui-chk-inp" data-gui-chk="1"${checked ? ' checked' : ''} data-gui-text="${escAttr(text)}">
        <span class="gui-chk-body"><span class="gui-chk-txt">${esc(text)}</span>${note}</span>
        ${tag}
      </label>`;
    }).join('');

    const actLabel = String(data.actionLabel || 'Thực thi các mục đã chọn');
    return `<div class="gui-card gui-checklist" data-gui-checklist="1">
      ${cardHead(ICO.list, 'DANH MỤC HÀNH ĐỘNG TƯƠNG TÁC', data.title || 'Kế hoạch thực hiện', data.subtitle, `${doneCount}/${items.length}`)}
      <div class="gui-prog"><span class="gui-prog-fill" style="width:${pct}%"></span></div>
      <div class="gui-chk-list">${rows}</div>
      <div class="gui-foot">
        <span class="gui-foot-stat" data-gui-chk-stat="1">${doneCount}/${items.length} mục đã đánh dấu</span>
        <button type="button" class="gui-btn primary" data-gui-run-checked="1">${ICO.play}<span>${esc(actLabel)}</span></button>
      </div>
    </div>`;
  }

  function renderCompare(data) {
    const opts = Array.isArray(data.options) ? data.options.slice(0, 4) : [];
    if (!opts.length) return '';
    const cols = opts.map((op, i) => {
      const name = String(op.name || op.title || `Phương án ${i + 1}`);
      const pros = Array.isArray(op.pros) ? op.pros.slice(0, 5) : [];
      const cons = Array.isArray(op.cons) ? op.cons.slice(0, 4) : [];
      const prompt = String(op.prompt || `Hãy triển khai theo phương án: ${name}`);
      return `<div class="gui-cmp-col${op.recommended ? ' is-rec' : ''}">
        <div class="gui-cmp-top">
          <div class="gui-cmp-nm">${esc(name)}</div>
          ${op.badge || op.recommended ? `<span class="gui-tag${op.recommended ? ' rec' : ''}">${esc(op.badge || 'Khuyên dùng')}</span>` : ''}
        </div>
        ${op.summary ? `<div class="gui-cmp-sum">${esc(op.summary)}</div>` : ''}
        ${pros.length ? `<ul class="gui-cmp-list pros">${pros.map(p => `<li><span>+</span>${esc(p)}</li>`).join('')}</ul>` : ''}
        ${cons.length ? `<ul class="gui-cmp-list cons">${cons.map(c => `<li><span>−</span>${esc(c)}</li>`).join('')}</ul>` : ''}
        <button type="button" class="gui-btn${op.recommended ? ' primary' : ''}" data-gui-send="${escAttr(prompt)}">
          <span>Chọn ${esc(name)}</span>${ICO.arrow}
        </button>
      </div>`;
    }).join('');

    return `<div class="gui-card gui-compare">
      ${cardHead(ICO.compare, 'MA TRẬN SO SÁNH PHƯƠNG ÁN', data.title || 'So sánh giải pháp', data.subtitle, `${opts.length} phương án`)}
      <div class="gui-cmp-grid" style="--cmp-cols:${Math.min(3, opts.length)}">${cols}</div>
    </div>`;
  }

  function renderSteps(data) {
    const items = Array.isArray(data.items) ? data.items.slice(0, 8) : [];
    if (!items.length) return '';
    const list = items.map((st, idx) => {
      const state = st.status === 'done' ? 'done' : st.status === 'active' ? 'active' : 'pending';
      const num = state === 'done' ? ICO.check : String(idx + 1);
      return `<div class="gui-step s-${state}">
        <div class="gui-step-dot">${num}</div>
        <div class="gui-step-body">
          <div class="gui-step-head">
            <span class="gui-step-t">${esc(st.title || `Bước ${idx + 1}`)}</span>
            ${st.badge ? `<span class="gui-tag${state === 'active' ? ' rec' : ''}">${esc(st.badge)}</span>` : ''}
          </div>
          ${st.desc ? `<div class="gui-step-d">${esc(st.desc)}</div>` : ''}
        </div>
      </div>`;
    }).join('');

    return `<div class="gui-card gui-steps">
      ${cardHead(ICO.flow, 'LUỒNG KIẾN TRÚC & THỰC THI', data.title || 'Các bước triển khai', data.subtitle, `${items.length} bước`)}
      <div class="gui-step-list">${list}</div>
    </div>`;
  }

  function renderUiThemeCard(data) {
    const cmd = String(data.command || '');
    const patchJson = data.patch ? JSON.stringify(data.patch) : '';
    const chips = Array.isArray(data.tags) ? data.tags.slice(0, 6) : [];
    return `<div class="gui-card gui-theme-card">
      ${cardHead(ICO.brand, 'AI TỰ BIẾN ĐỔI GIAO DIỆN', data.title || 'Đề xuất giao diện Dominus mới', data.subtitle || cmd, 'Xem trước an toàn', true)}
      ${chips.length ? `<div class="gui-tag-row">${chips.map(c => `<span class="gui-tag">${esc(c)}</span>`).join('')}</div>` : ''}
      <div class="gui-foot">
        <span class="gui-foot-stat">Có thể hoàn tác 1 bấm bất cứ lúc nào</span>
        <div class="gui-foot-btns">
          <button type="button" class="gui-btn" data-gui-ui-preview="${escAttr(cmd)}" data-gui-ui-patch="${escAttr(patchJson)}">${ICO.spark}<span>Xem trước trực tiếp</span></button>
          <button type="button" class="gui-btn primary" data-gui-ui-apply="${escAttr(cmd)}" data-gui-ui-patch="${escAttr(patchJson)}">${ICO.check}<span>Áp dụng luôn</span></button>
        </div>
      </div>
    </div>`;
  }

  // Render một block ```dominus-ui thành thẻ tương tác; nếu JSON chưa đầy đủ lúc đang stream
  // thì hiện khung chờ gọn đẹp thay vì vỡ JSON thô.
  FP.renderGenUiBlock = function (raw) {
    const parsed = safeParseJson(raw);
    if (!parsed || typeof parsed !== 'object') {
      const trimmed = String(raw || '').trim();
      if (trimmed.startsWith('{') && !trimmed.endsWith('}')) {
        return `<div class="gui-card gui-streaming"><span class="step-spin"></span><span>Đang dựng thẻ tương tác Dominus…</span></div>`;
      }
      return '';
    }
    const t = String(parsed.type || '').toLowerCase();
    if (t === 'choices' || t === 'options') return renderChoices(parsed);
    if (t === 'metrics' || t === 'chart' || t === 'stats') return renderMetrics(parsed);
    if (t === 'checklist' || t === 'tasks' || t === 'todo') return renderChecklist(parsed);
    if (t === 'compare' || t === 'comparison') return renderCompare(parsed);
    if (t === 'steps' || t === 'flow' || t === 'pipeline') return renderSteps(parsed);
    if (t === 'ui_theme' || t === 'theme') return renderUiThemeCard(parsed);
    return '';
  };

  // Nâng cấp dòng Markdown `- [ ] ...` và `- [x] ...` thành ô tick tương tác nhẹ ngay trong tin nhắn.
  FP.enhanceTaskLists = function (escapedHtml) {
    return String(escapedHtml).replace(
      /(^|\n)[ \t]*[-*][ \t]+\[([ xX])\][ \t]+([^\n]+)/g,
      (_m, br, mark, label) => {
        const done = mark.toLowerCase() === 'x';
        return `${br}<label class="md-task${done ? ' is-done' : ''}" data-md-task="1"><input type="checkbox"${done ? ' checked' : ''}><span>${label}</span></label>`;
      }
    );
  };

  // Uỷ quyền sự kiện cho toàn bộ thẻ Generative UI bên trong #chat
  FP.bindGenUiEvents = function (chatEl) {
    if (!chatEl || chatEl.dataset.genUiBound) return;
    chatEl.dataset.genUiBound = '1';

    chatEl.addEventListener('change', e => {
      const chk = e.target.closest('[data-gui-chk]');
      if (chk) {
        const row = chk.closest('[data-gui-chk-row]');
        if (row) row.classList.toggle('is-done', chk.checked);
        const card = chk.closest('[data-gui-checklist]');
        if (card) {
          const all = [...card.querySelectorAll('[data-gui-chk]')];
          const done = all.filter(c => c.checked).length;
          const pct = all.length ? Math.round((done / all.length) * 100) : 0;
          const fill = card.querySelector('.gui-prog-fill');
          if (fill) fill.style.width = `${pct}%`;
          const badge = card.querySelector('.gui-badge');
          if (badge) badge.textContent = `${done}/${all.length}`;
          const stat = card.querySelector('[data-gui-chk-stat]');
          if (stat) stat.textContent = `${done}/${all.length} mục đã đánh dấu`;
        }
        return;
      }

      const mdTask = e.target.closest('[data-md-task] input[type="checkbox"]');
      if (mdTask) {
        const wrap = mdTask.closest('[data-md-task]');
        if (wrap) wrap.classList.toggle('is-done', mdTask.checked);
      }
    });

    chatEl.addEventListener('click', e => {
      // 1. Bấm chọn phương án (Choices / Compare) → gửi thẳng vào Chat (giữ Shift để chỉ điền vào ô nhập)
      const sendBtn = e.target.closest('[data-gui-send]');
      if (sendBtn) {
        const prompt = sendBtn.dataset.guiSend || '';
        if (!prompt) return;
        const grid = sendBtn.closest('.gui-choice-grid, .gui-cmp-grid');
        if (grid) {
          for (const el of grid.querySelectorAll('.is-chosen')) el.classList.remove('is-chosen');
          const holder = sendBtn.closest('.gui-choice, .gui-cmp-col') || sendBtn;
          holder.classList.add('is-chosen');
        }
        if (e.shiftKey) {
          const inp = document.getElementById('input');
          if (inp) {
            inp.value = prompt;
            if (FP.activeView) FP.activeView().draft = prompt;
            if (FP.autoGrow) FP.autoGrow();
            inp.focus();
          }
          FP.toast('Đã điền lựa chọn vào khung soạn tin');
        } else if (typeof FP.sendQuickPrompt === 'function') {
          FP.sendQuickPrompt(prompt);
        }
        return;
      }

      // 2. Bấm "Thực thi các mục đã chọn" trong Checklist
      const runChk = e.target.closest('[data-gui-run-checked]');
      if (runChk) {
        const card = runChk.closest('[data-gui-checklist]');
        if (!card) return;
        const chosen = [...card.querySelectorAll('[data-gui-chk]:checked')]
          .map(el => el.dataset.guiText || '')
          .filter(Boolean);
        if (!chosen.length) {
          FP.toast('Hãy đánh dấu ít nhất 1 mục để thực thi', { tone: 'warn' });
          return;
        }
        const msg = `Hãy thực hiện lần lượt các mục tôi đã chọn:\n${chosen.map((t, i) => `${i + 1}. ${t}`).join('\n')}`;
        if (typeof FP.sendQuickPrompt === 'function') FP.sendQuickPrompt(msg);
        return;
      }

      // 3. Bấm Xem trước / Áp dụng giao diện ngay từ thẻ AI đề xuất
      const prevBtn = e.target.closest('[data-gui-ui-preview], [data-gui-ui-apply]');
      if (prevBtn) {
        const isApply = prevBtn.hasAttribute('data-gui-ui-apply');
        const cmd = prevBtn.dataset.guiUiPreview || prevBtn.dataset.guiUiApply || '';
        const rawPatch = prevBtn.dataset.guiUiPatch || '';
        let patch = null;
        if (rawPatch) { try { patch = JSON.parse(rawPatch); } catch {} }
        const rect = prevBtn.getBoundingClientRect();
        const origin = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        if (patch && typeof FP.previewUiDesign === 'function') {
          if (isApply && typeof FP.applyUiDesign === 'function') {
            FP.applyUiDesign(patch, { persist: true, origin, label: cmd || 'Đề xuất từ AI' });
          } else {
            FP.previewUiDesign(patch, { origin, label: cmd || 'Đề xuất từ AI' });
          }
        } else if (cmd && typeof FP.runUiCommand === 'function') {
          FP.runUiCommand(cmd, { apply: isApply, origin });
        }
      }
    });
  };

  // Thẻ giới thiệu tương tác (chạy cục bộ bằng lệnh `/ui-demo`, 0 độ trễ, 0 tốn token)
  FP.injectGenUiDemo = async function () {
    const curTab = FP.activeTab && FP.activeTab();
    if (curTab && curTab.kind === 'multiagent' && FP.S && Array.isArray(FP.S.tabs)) {
      const chatTab = FP.S.tabs.find(t => t && t.kind !== 'multiagent');
      if (chatTab && window.freePi && window.freePi.selectTab) {
        await window.freePi.selectTab(chatTab.id);
      } else if (window.freePi && window.freePi.createTab) {
        await window.freePi.createTab({});
      }
      await new Promise(r => setTimeout(r, 120));
    }
    const v = FP.activeView && FP.activeView();
    if (!v) return false;
    const demoText = [
      'Dưới đây là bản minh hoạ trực tiếp **Generative UI Cards** tích hợp ngay trong hội thoại của **Dominus** — bạn có thể bấm tương tác trực tiếp trên từng thẻ:',
      '',
      '```dominus-ui',
      JSON.stringify({
        type: 'ui_theme',
        title: 'Thử nghiệm tự biến đổi giao diện trong 1 bấm',
        subtitle: 'Biến đổi sang tông Ngọc lục bảo Obsidian gọn gàng — luôn có nút Hoàn tác',
        command: 'xanh ngọc biển sâu, gọn gàng, hiệu ứng VIP',
        tags: ['Nền Tối', 'Ngọc lục bảo', 'Bo góc sắc nét', '60fps'],
        patch: { theme: 'dark', accent: 'emerald', radius: 'sharp', motion: 'vivid', vibrancy: 'vivid', surface: 'glass' }
      }),
      '```',
      '',
      '```dominus-ui',
      JSON.stringify({
        type: 'metrics',
        title: 'Hiệu năng Adaptive Workspace',
        subtitle: 'Đo trực tiếp trên nhân Electron của Dominus',
        badge: 'Trực tiếp',
        kpis: [
          { label: 'Khung hình', value: '60 FPS', delta: 'Ổn định', tone: 'ok' },
          { label: 'Chuyển Sáng/Tối', value: '420 ms', delta: '1 nhịp GPU', tone: 'accent' },
          { label: 'Chế độ tự động', value: '3 tầng', delta: 'Sẵn sàng', tone: 'ok' }
        ],
        bars: [
          { label: 'Đồng bộ Dark & Light', value: 100, max: 100, unit: '%', tone: 'accent' },
          { label: 'Độ mượt chuyển cảnh', value: 98, max: 100, unit: '%', tone: 'info' },
          { label: 'Tiết kiệm tài nguyên khi nền tĩnh', value: 92, max: 100, unit: '%', tone: 'ok' }
        ]
      }),
      '```',
      '',
      '```dominus-ui',
      JSON.stringify({
        type: 'choices',
        title: 'Bạn muốn tiếp tục tối ưu phần nào?',
        subtitle: 'Bấm trực tiếp một thẻ để gửi lệnh (giữ Shift + bấm để chỉ điền vào ô nhập)',
        items: [
          { title: 'Khảo sát kiến trúc dự án', desc: 'Quét thư mục, dựng bản đồ module & chỉ ra điểm trọng yếu', tag: 'Đề xuất', recommended: true, prompt: 'Khảo sát cấu trúc dự án hiện tại và trình bày bằng thẻ trực quan.' },
          { title: 'Rà soát lỗi & hiệu năng', desc: 'Tìm bottleneck, lỗi tiềm ẩn và lập checklist xử lý ưu tiên', tag: 'Nhanh', prompt: 'Rà soát toàn bộ dự án, tìm lỗi tiềm ẩn và tạo checklist ưu tiên để tôi chọn.' },
          { title: 'Thiết kế giao diện mới', desc: 'So sánh 2 hướng thiết kế rồi dựng nguyên mẫu sạch đẹp', tag: 'UI/UX', prompt: 'Đề xuất 2 phương án thiết kế giao diện bằng thẻ so sánh để tôi chọn.' }
        ]
      }),
      '```',
      '',
      '```dominus-ui',
      JSON.stringify({
        type: 'checklist',
        title: 'Danh sách kiểm tra nhanh',
        subtitle: 'Tick các mục bạn muốn rồi bấm Thực thi',
        actionLabel: 'Thực thi các mục đã chọn',
        items: [
          { text: 'Kiểm tra chất lượng code & lint toàn dự án', note: 'Quét lỗi cú pháp và cảnh báo', done: true, tag: 'An toàn' },
          { text: 'Tối ưu tốc độ phản hồi & bộ nhớ', note: 'Đo thời gian thực thi chính', done: false, tag: 'Hiệu năng' },
          { text: 'Bổ sung test tự động cho luồng quan trọng', note: 'Đảm bảo không hồi quy', done: false, tag: 'Kiểm thử' }
        ]
      }),
      '```'
    ].join('\n');

    v.messages = [...(v.messages || []), {
      role: 'assistant',
      parts: [{ kind: 'text', text: demoText }],
      text: demoText
    }];
    v.chatKey = '';
    if (typeof FP.renderChat === 'function') FP.renderChat();
    FP.toast('Đã hiển thị bộ thẻ Generative UI tương tác!', { tone: 'success' });
    return true;
  };

  // Xử lý lệnh nhanh `/ui ...` và `/ui-demo` ngay trong khung soạn tin Chat
  FP.handleLocalChatCommand = function (rawText) {
    const t = String(rawText || '').trim();
    if (!t.startsWith('/')) return false;

    if (/^\/(ui-demo|demo-ui|genui)$/i.test(t)) {
      FP.injectGenUiDemo();
      return true;
    }
    if (/^\/ui$/i.test(t)) {
      if (typeof FP.openTheme === 'function') FP.openTheme('studio');
      return true;
    }
    const uiMatch = t.match(/^\/ui\s+([\s\S]+)$/i);
    if (uiMatch) {
      const cmd = uiMatch[1].trim();
      if (/^(reset|mặc định|mac dinh|khôi phục|khoi phuc|hoàn tác|hoan tac)$/i.test(cmd)) {
        if (typeof FP.rollbackUiDesign === 'function' && FP.rollbackUiDesign()) return true;
        if (typeof FP.resetUiDesign === 'function') { FP.resetUiDesign(); return true; }
      }
      if (/^(gợi ý|goi y|đề xuất|de xuat|auto|tự động|tu dong|smart|thông minh|thong minh)$/i.test(cmd)) {
        if (typeof FP.suggestSmartUi === 'function') { FP.suggestSmartUi(); return true; }
      }
      if (typeof FP.runUiCommand === 'function') {
        FP.runUiCommand(cmd, { apply: false });
        return true;
      }
    }
    return false;
  };
})(window.FP);
