// Renderer — chip model và hộp thoại Providers & API keys.
//
// Model lấy từ chính pi: main mở menu /model, đọc danh sách (lật trang cho tới hết)
// rồi huỷ menu, nên GUI luôn thấy đúng những model mà tài khoản đang có — không
// chép lại catalog của free-pi. Chọn model thì gửi đúng lệnh "/model provider/id".
window.FP = window.FP || {};

(function (FP) {
  const S = FP.S;
  const $ = id => document.getElementById(id);

  // cache: danh sách đọc được lần trước, để mở menu là thấy ngay (đọc từ pi mất ~10s).
  // incomplete: lần đọc gần nhất pi báo danh sách còn thiếu (catalog chưa tải xong) —
  // khi đó KHÔNG được cache, và menu phải nói rõ là đang thiếu.
  const state = { open: false, rows: [], selected: 0, filter: '', waiting: false, current: '', cache: [], incomplete: false };

  function popEl() { return $('modelPop'); }

  // ------------------------------------------------------------ hạng & giá

  // pi tự ghi hạng của từng model trong dòng "Model Name:" của menu /model:
  //   "Particle-1 · 🔥 Free Unlimited: limited time"          → không tốn credit
  //   "GPT-OSS 20B · ~0.3x usage"                             → trừ credit thường
  //   "DeepSeek V4 Pro · ~5.9x usage · needs premium credits" → cần credit đã nạp
  // Endpoint tự thêm (Fosta…) không có nhãn của pi, nên đọc hệ số nhân token từ
  // GET /usage (pricing.modelMultipliers); không đọc được thì dùng bảng dự phòng.
  // Không model nào của endpoint tự thêm là "free": vẫn trừ token trong ví.
  const FOSTA_FALLBACK = {
    luna: 0.5,
    sol: 1,
    astra: 2,
    'claude-sonnet': 2,
    'claude-opus': 4,
    'claude-fable': 8
  };

  // Hệ số nhân token của model thuộc endpoint tự thêm (0 = không rõ).
  function customMultiplier(row) {
    const usage = (S.meta.usage || {})[row.provider] || {};
    const list = usage.multipliers || [];
    const id = String(row.id || '').toLowerCase();
    let best = null;
    for (const m of list) {
      if (!m.match || !id.includes(m.match)) continue;
      if (!best || m.match.length > best.match.length) best = m;
    }
    if (best && best.multiplier) return best.multiplier;
    for (const [k, v] of Object.entries(FOSTA_FALLBACK)) if (id.includes(k)) return v;
    return 0;
  }

  // Model gọi qua /v1/messages (claude-*) dùng chung ví token với các model khác
  // — không có khái niệm "cần nạp riêng" nên không gắn nhãn đó.

  // rank: 0 = miễn phí, 1 = credit/token thường, 2 = cần credit đã nạp, 3 = không rõ.
  // Picker 0.6.30 ghi thẳng hạng + hệ số trên dòng model ("🔥 GPT-OSS 20B [Free]
  // ~0.3x"), nên đọc các trường đó trước; nhãn "Model Name:" giờ chỉ còn một câu
  // diễn giải dài ("Uses 0.3x the credits, so ..."), không chứa "~Nx usage" nữa.
  //
  // Nhãn hiện ra: unlimited → "🔥 Unlimited 🔥"; có hệ số → "N×" với màu theo hạng
  // (vàng = phải nạp premium, xám = không cần). Model [defense] mang thêm cờ riêng.
  function tierOf(row) {
    const access = String(row.access || '');
    const usage = Number(row.usage) || 0;
    if (access === 'free_unlimited') return { rank: 0, cost: 0, badge: 'Unlimited', note: 'Free Unlimited - limited time' };
    if (access === 'premium_only') {
      return { rank: 2, cost: usage || 50, badge: usage ? `${usage}×` : 'premium', note: 'Premium Credits Only — phải nạp credit' };
    }
    if (access === 'free') return { rank: 1, cost: usage, badge: usage ? `${usage}×` : '', note: 'Free — không cần premium credits' };

    const label = row.label || '';
    if (/Free Unlimited/i.test(label)) return { rank: 0, cost: 0, badge: 'Unlimited', note: label };
    const mult = /~([\d.]+)x usage/i.exec(label);
    const premium = /premium credits/i.test(label);
    if (mult) {
      if (premium) return { rank: 2, cost: Number(mult[1]), badge: `${mult[1]}×`, note: label };
      return { rank: 1, cost: Number(mult[1]), badge: `${mult[1]}×`, note: label };
    }
    if (/fusion/i.test(label)) return { rank: 2, cost: 50, badge: 'premium', note: label };
    if (premium) return { rank: 2, cost: 50, badge: 'premium', note: label };

    if (row.custom) {
      const x = customMultiplier(row);
      return {
        rank: 1,
        fam: /^claude/i.test(String(row.id || '')) ? 1 : 0,
        cost: x || 99,
        badge: x ? `${x}×` : '',
        note: 'trừ token trong ví dùng chung (token có thể nhận miễn phí, nhưng dùng model vẫn tốn)'
      };
    }
    return { rank: 3, cost: 999, badge: '', note: label };
  }

  // Trong mỗi nhóm: miễn phí trước, rồi tới credit thường, cuối là credit nạp;
  // cùng hạng thì xếp theo mức tiêu thụ token tăng dần (nhóm openai trước claude).
  // Model [defense] xuống cuối nhóm để loại thường đứng trước.
  function sortByCost(rows) {
    return rows
      .map(r => ({ r, t: tierOf(r) }))
      .sort((a, b) => a.t.rank - b.t.rank || Number(!!a.r.defense) - Number(!!b.r.defense)
        || (a.t.fam || 0) - (b.t.fam || 0)
        || a.t.cost - b.t.cost || a.r.id.localeCompare(b.r.id))
      .map(o => o.r);
  }

  function customProviders() {
    const list = (S.meta.providers && S.meta.providers.providers) || [];
    return list.filter(p => Array.isArray(p.models) && p.models.length);
  }

  // Nhóm hiển thị: model của free-pi trước, model từ endpoint tự thêm (fosta…) ở dưới.
  function buildGroups() {
    const q = state.filter.trim().toLowerCase();
    const match = s => !q || s.toLowerCase().includes(q);
    const groups = [];
    const byProvider = new Map();

    for (const r of state.rows) {
      const key = (FP.displayProviderName ? FP.displayProviderName(r.provider) : (r.provider || 'Dominus'));
      if (!byProvider.has(key)) byProvider.set(key, []);
      byProvider.get(key).push(r);
    }

    const customIds = new Set(customProviders().map(p => p.id.toLowerCase()));
    const names = [...byProvider.keys()].sort(
      (a, b) => Number(customIds.has(a.toLowerCase())) - Number(customIds.has(b.toLowerCase()))
    );
    for (const name of names) groups.push({ name, rows: byProvider.get(name) });

    // Endpoint đã lưu trong models.json nhưng pi không đưa vào menu mặc định: vẫn
    // chọn được — setModel mở picker ở phạm vi "all" (Tab) nên thấy mọi provider.
    for (const p of customProviders()) {
      const dispP = FP.displayProviderName ? FP.displayProviderName(p.name || p.id) : (p.name || p.id);
      if (names.some(n => n.toLowerCase() === p.id.toLowerCase() || n.toLowerCase() === dispP.toLowerCase())) continue;
      groups.push({
        name: `${dispP} · models.json`,
        rows: p.models.map(m => ({ id: m.id, provider: p.id, custom: true, api: m.api }))
      });
    }

    return groups
      // Trong mỗi nhóm: miễn phí → credit thường → credit đã nạp, cùng hạng thì
      // tốn ít token trước.
      .map(g => ({ ...g, rows: sortByCost(g.rows.filter(r => match(`${r.id} ${r.provider}`))) }))
      .filter(g => g.rows.length);
  }

  function renderRows() {
    const list = $('modelList');
    if (state.waiting && !state.rows.length && !customProviders().length) {
      list.innerHTML = '<div class="pop-empty">Đang đọc danh sách model của Dominus…</div>';
      return;
    }
    const groups = buildGroups();
    if (!groups.length) {
      list.innerHTML = state.waiting
        ? '<div class="pop-empty">Đang đọc danh sách model của Dominus…</div>'
        : '<div class="pop-empty">Chưa đọc được danh sách model. Kiểm tra lại Kết nối API hoặc tải lại danh sách model.</div>';
      return;
    }

    const tab = FP.activeTab();
    const mine = (tab && (tab.model || '')).toLowerCase();
    const qActive = !!(($('modelSearch') && $('modelSearch').value) || '').trim();
    const famClass = id => {
      const s = String(id || '').toLowerCase();
      if (s.includes('claude')) return 'fam-claude';
      if (s.includes('gpt') || s.startsWith('o1') || s.startsWith('o3') || s.startsWith('o4')) return 'fam-gpt';
      if (s.includes('gemini')) return 'fam-gemini';
      if (s.includes('deepseek') || s.includes('qwen') || s.includes('kimi') || s.includes('glm')) return 'fam-cn';
      return 'fam-def';
    };
    const CHK_SVG = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';
    const CPU_SVG = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="16" height="16" x="4" y="4" rx="2"/><rect width="6" height="6" x="9" y="9" rx="1"/><path d="M15 2v2"/><path d="M15 20v2"/><path d="M2 15h2"/><path d="M2 9h2"/><path d="M20 15h2"/><path d="M20 9h2"/><path d="M9 2v2"/><path d="M9 20v2"/></svg>';

    let html = '';
    for (const g of groups) {
      html += `<div class="pop-group"><span class="pg-l">${CPU_SVG}<span>${FP.esc(g.name)}</span></span><span class="pg-cnt">${g.rows.length}</span></div>`;
      for (const r of g.rows) {
        const ref = (r.provider + '/' + r.id).toLowerCase();
        const isSel = Boolean(r.active) || Boolean(mine && ref === mine);
        const t = tierOf(r);
        const badge = t.badge
          ? `<span class="tier t${t.rank}" title="${FP.esc(t.note || '')}">${FP.esc(t.badge)}</span>`
          : '';
        const def = r.defense
          ? '<span class="tier tdef" title="model kiểu defense (uncensored/abliterated)">defense</span>'
          : '';
        const provLabel = FP.displayProviderName ? FP.displayProviderName(r.provider) : r.provider;
        const provTag = qActive ? `<span class="pf">${FP.esc(provLabel)}</span>` : '';
        html += `<div class="pop-row model-row${isSel ? ' sel' : ''}" data-ref="${FP.esc(r.provider + '/' + r.id)}" title="${FP.esc(t.note || r.provider + '/' + r.id)}">
          <span class="fam-dot ${famClass(r.id)}"></span>
          <span class="mid">${FP.esc(r.id)}</span>
          ${badge}${def}${provTag}
          <span class="ck">${isSel ? CHK_SVG : ''}</span>
        </div>`;
      }
    }
    // Pi vừa tải lại catalog nên danh sách này có thể còn thiếu: nói rõ còn thiếu
    // bao nhiêu để người dùng không tưởng model mất hẳn.
    if (state.incomplete) {
      const total = Number(S.meta.menuTotal) || 0;
      const left = total ? `${state.rows.length}/${total}` : `${state.rows.length}`;
      html += `<div class="pop-empty">Mới đọc được ${left} model — Dominus đang đồng bộ catalog. Mở lại menu sau vài giây.</div>`;
    }
    list.innerHTML = html;
  }

  // ------------------------------------------------------- số dư token endpoint

  // 42238752.948 -> "42,238,753"; phần trăm giữ một số lẻ khi cần.
  function fullNum(n) {
    return Math.round(Number(n) || 0).toLocaleString('en-US');
  }

  // Một provider tự thêm, hai kiểu số:
  //   Fosta (có /usage chuẩn): "Fosta: còn lại / tổng token (đã dùng N token)"
  //   Bansos (chỉ có /dashboard/billing/*): "Bansos: còn lại token" — API không có
  //   trần kỳ nên không bịa "đã dùng".
  function providerTokenText(label, quota, billing) {
    const remaining = fullNum(quota.remaining);
    if (billing) return `${label}: ${remaining} token`;
    const limit = Number(quota.limit);
    const used = Number.isFinite(limit) && limit > 0 ? limit - Number(quota.remaining) : Number(quota.used);
    if (!Number.isFinite(limit) || limit <= 0) return `${label}: ${remaining} token`;
    return `${label}: ${remaining} / ${fullNum(limit)} token (đã dùng ${fullNum(used)} token)`;
  }

  // Phần "Free PI: ..." của dòng đáy, lấy từ GET https://api.freepi.ai/me/stats.
  // Dạng: Free PI: 8,846 / 9,000 +6,000 credits (đã dùng: 660,133,551 token - hôm nay: 43,049,354 token)
  function freePiText() {
    const st = S.meta.freepiStats;
    if (st && st.ok) {
      const credits = `${fullNum(st.remainingCredits)} / ${fullNum(st.allowanceCredits)} +${fullNum(st.bonusCredits)} credits`;
      return `Credits: ${credits} (đã dùng: ${fullNum(st.lifetimeTokens)} token - hôm nay: ${fullNum(st.todayTokens)} token)`;
    }
    // API lỗi (chưa login / mất mạng): giữ số credits đọc được từ dòng đáy.
    const tui = S.meta.creditsTui;
    if (tui) return `Credits: ${tui}`;
    // Máy không dùng FreePi (chỉ provider tự thêm): KHÔNG hiện "Free PI" nữa — hiện
    // đúng nguồn đang gọi, nếu không người dùng tưởng app vẫn phụ thuộc FreePi.
    return apiSourceText();
  }

  // "API: Fosta · gpt-6.2-astra" — nguồn gọi của tab đang xem (tab API có `provider`).
  function apiSourceText() {
    const tab = FP.activeTab && FP.activeTab();
    if (!tab || !tab.model) return '';
    const ref = String(tab.model);
    const i = ref.indexOf('/');
    const provider = FP.displayProviderName(tab.provider || (i > 0 ? ref.slice(0, i) : 'api'));
    const model = i > 0 ? ref.slice(i + 1) : ref;
    return `API: ${provider} · ${model}`;
  }

  function freePiTitle() {
    const st = S.meta.freepiStats;
    if (!st || !st.ok) return 'Chưa đọc được thống kê credits Dominus';
    const when = new Date(st.at).toLocaleTimeString('vi-VN');
    const lines = [
      `Hôm nay: đã dùng ${fullNum(st.usedCredits)} / ${fullNum(st.allowanceCredits)} credits · còn ${fullNum(st.remainingCredits)}`,
      `Token hôm nay: ${fullNum(st.todayTokens)} (${fullNum(st.promptTokensToday)} prompt + ${fullNum(st.completionTokensToday)} completion)`,
      `Tổng đời: ${fullNum(st.lifetimeRequests)} request · ${fullNum(st.lifetimeTokens)} token · $${(st.spentUsdLifetime || 0).toFixed(4)}`,
      `Request hôm nay: ${fullNum(st.requestCountToday)} · ví ${fullNum(st.bonusCredits)} bonus + ${fullNum(st.premiumCredits)} premium`,
      st.refillAt ? `Credits reset: ${new Date(st.refillAt).toLocaleString('vi-VN')}` : '',
      `Cập nhật lúc ${when} từ cổng thống kê Dominus`
    ];
    return lines.filter(Boolean).join('\n');
  }

  // Dòng đáy: ví free-pi + số dư từng endpoint tự thêm, cách nhau bằng |.
  //
  // Hai chế độ hiển thị (settings.walletDisplay):
  //   'split' (mặc định) — mỗi endpoint một cụm, đúng như trước giờ
  //   'merge' — endpoint CÙNG baseUrl gộp thành một cụm: cộng token còn lại, cộng
  //             token tổng, cộng token đã dùng (bansos/bansos-1/… là cùng một ví,
  //             khác khoá thôi — tách ra thì nhìn 4 dòng mà không biết tổng còn bao nhiêu)
  function walletMode() {
    const s = (S.meta.settings && S.meta.settings.walletDisplay) || '';
    return s === 'merge' ? 'merge' : 'split';
  }
  FP.walletMode = walletMode;

  function hostOf(baseUrl) {
    try { return new URL(String(baseUrl)).hostname.replace(/^www\./, ''); } catch { return ''; }
  }

  // Cộng số dư của nhiều khoá cùng một endpoint. `limit` chỉ cộng khi có endpoint
  // thật sự khai trần (billing cũng có trần riêng), còn không thì chỉ hiện số dư —
  // không bịa "đã dùng" khi API không nói.
  function mergeQuota(members) {
    let remaining = 0, limit = 0, used = 0, anyLimit = false, pctSum = 0;
    for (const m of members) {
      const q = m.u.quota || {};
      const lim = Number(q.limit) || 0;
      const rem = Number(q.remaining) || 0;
      remaining += rem;
      if (lim > 0) { limit += lim; anyLimit = true; }
      used += Number.isFinite(Number(q.used)) ? Number(q.used) : (lim > 0 ? Math.max(0, lim - rem) : 0);
      pctSum += Number(q.percentUsed) || 0;
    }
    const percentUsed = anyLimit && limit > 0 ? (used / limit) * 100 : (members.length ? pctSum / members.length : 0);
    return { limit: anyLimit ? limit : 0, remaining, used, percentUsed };
  }

  function renderWallet() {
    const creditsEl = $('credits');
    if (creditsEl) {
      const text = freePiText();
      creditsEl.textContent = text;
      creditsEl.title = text ? freePiTitle() : '';
    }
    // Máy không có tài khoản FreePi: nút làm mới số dư FreePi vô nghĩa ⇒ ẩn.
    const noAccount = !!((S.meta.freepiStats || {}).code === 'no_account');
    const refreshBtn = $('walletRefresh');
    if (refreshBtn) refreshBtn.hidden = noAccount;

    const el = $('provTokens');
    if (!el) return;
    const usage = S.meta.usage || {};
    const mode = walletMode();
    const modeBtn = $('walletMode');
    if (modeBtn) {
      modeBtn.textContent = mode === 'merge' ? 'gộp' : 'tách';
      modeBtn.classList.toggle('on', mode === 'merge');
      modeBtn.title = mode === 'merge'
        ? 'Đang GỘP: các endpoint cùng baseUrl cộng chung số dư — bấm để tách ra từng khoá'
        : 'Đang TÁCH: mỗi khoá một cụm số dư — bấm để gộp các endpoint cùng baseUrl';
    }

    const entries = [];
    for (const p of customProviders()) {
      const u = usage[p.id];
      if (!u || !u.ok || !u.quota) continue;
      entries.push({ p, u });
    }

    const rows = [];
    let worst = 2;   // 2 = còn nhiều, 1 = trung bình, 0 = sắp hết
    if (mode === 'merge') {
      const groups = new Map();
      for (const e of entries) {
        const host = hostOf(e.p.baseUrl || e.p.upstreamBaseUrl) || e.p.id;
        if (!groups.has(host)) groups.set(host, []);
        groups.get(host).push(e);
      }
      for (const [host, members] of groups) {
        const quota = mergeQuota(members);
        const billing = !(quota.limit > 0);
        const label = host.charAt(0).toUpperCase() + host.slice(1) + (members.length > 1 ? ` (×${members.length})` : '');
        const left = 100 - (Number(quota.percentUsed) || 0);
        const level = left > 40 ? 2 : left > 20 ? 1 : 0;
        if (level < worst) worst = level;
        rows.push({
          billing, level,
          text: providerTokenText(label, quota, billing),
          note: `${host} · gộp ${members.length} khoá: ${members.map(m => m.p.id).join(', ')}`
        });
      }
    } else {
      for (const { p, u } of entries) {
        const name = FP.displayProviderName(p.name || p.id);
        const label = name.charAt(0).toUpperCase() + name.slice(1);
        const left = 100 - (Number(u.quota.percentUsed) || 0);
        const level = left > 40 ? 2 : left > 20 ? 1 : 0;
        if (level < worst) worst = level;
        rows.push({ billing: !!u.billing, level, text: providerTokenText(label, u.quota, !!u.billing), note: '' });
      }
    }

    // Endpoint có /usage chuẩn đứng trước (Fosta), endpoint chỉ có billing đứng sau (Bansos).
    rows.sort((a, b) => Number(a.billing) - Number(b.billing) || a.text.localeCompare(b.text));
    const parts = rows.map(r => r.text);
    el.textContent = parts.join(' | ');
    el.className = parts.length ? `lv${worst}` : '';
    const notes = rows.map(r => r.note).filter(Boolean);
    el.title = parts.length
      ? [
        mode === 'merge' ? 'Số dư đã GỘP theo baseUrl (cộng còn lại + tổng + đã dùng của từng khoá).' : 'Số dư TÁCH từng khoá.',
        'Fosta đọc từ GET <baseUrl>/usage; Bansos đọc từ <baseUrl>/dashboard/billing/* (API chỉ có số dư, không có trần kỳ).',
        ...notes
      ].join('\n')
      : '';
  }

  FP.renderWallet = renderWallet;

  // Đổi chế độ tách/gộp rồi vẽ lại ngay (không cần đọc lại API: đã có số trong S.meta.usage).
  FP.toggleWalletMode = async function () {
    const next = walletMode() === 'merge' ? 'split' : 'merge';
    S.meta.settings = { ...(S.meta.settings || {}), walletDisplay: next };
    renderWallet();
    try { await window.freePi.setSettings({ walletDisplay: next }); } catch {}
    FP.toast(next === 'merge'
      ? 'Số dư: GỘP theo baseUrl (các khoá cùng endpoint cộng chung)'
      : 'Số dư: TÁCH từng khoá');
    return next;
  };

  // Badge hàng đợi: hiện khi proxy thật sự đang giữ request vì 503 LX-503-QUEUE.
  // Bản 2.6 thêm đồng hồ đếm và nút bỏ chờ: trước đây chờ mù tới 20 phút nên người
  // dùng đọc thành "app treo".
  let proxyTimer = null;

  function fmtDur(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }

  function paintProxyClock() {
    const el = $('proxyState');
    const s = S.meta.proxy;
    const btn = $('proxyCancel');
    if (!el) return;
    if (!s || !s.active || !s.waiting || !s.current) {
      if (btn) btn.hidden = true;
      return;
    }
    const c = s.current;
    const left = s.maxHoldMs ? Math.max(0, s.maxHoldMs - (c.elapsedMs || 0)) : 0;
    el.textContent = `⏳ ${c.provider || 'Bansos'} · chờ hàng đợi ${fmtDur(c.elapsedMs || 0)}${s.maxHoldMs ? ' / ' + fmtDur(s.maxHoldMs) : ''} · lần ${c.attempt || 1}`;
    el.title = `Hàng đợi đầy (503 LX-503-QUEUE). Proxy giữ request và ping mỗi 5 giây.\n` +
      `Đã chờ ${fmtDur(c.elapsedMs || 0)}, còn tối đa ${fmtDur(left)}.\n` +
      `Số lần phải chờ: ${s.holds || 0} · ping: ${s.pings || 0} · gộp trùng: ${s.deduped || 0} · bỏ cuộc: ${s.gaveUp || 0}.\n` +
      `Bấm ⏹ để bỏ chờ (Dominus nhận kết quả ngay thay vì chờ tiếp).`;
    if (btn) btn.hidden = false;
  }


  // Nút ⏹ cạnh badge: bỏ chờ → pi nhận 503 ngay thay vì ngồi đợi tới trần.
  const proxyCancelBtn = $('proxyCancel');
  if (proxyCancelBtn) {
    proxyCancelBtn.addEventListener('click', async () => {
      proxyCancelBtn.disabled = true;
      try {
        const r = await window.freePi.cancelQueue();
        const n = (r && r.cancelled) || 0;
        FP.toast(n ? `Đã bỏ chờ ${n} yêu cầu — Dominus sẽ phản hồi ngay` : 'Không có yêu cầu nào đang chờ');
      } catch (err) {
        FP.toast('Không bỏ chờ được: ' + ((err && err.message) || err));
      } finally {
        proxyCancelBtn.disabled = false;
      }
    });
  }

  // Đọc số dư endpoint tự thêm (Fosta: /usage, Bansos: /dashboard/billing/*) và
  // số liệu tài khoản free-pi (/me/stats), rồi vẽ lại dòng đáy.
  FP.refreshUsage = async function (opts) {
    const force = !!(opts && opts.force);
    try {
      const [prov, st] = await Promise.all([
        window.freePi.providerUsage(),
        // Nhịp cập nhật ngắn hơn TTL mặc định của main thì phải nói rõ TTL, nếu không
        // main trả lại số trong cache và đồng hồ “chạy” mà số không đổi.
        window.freePi.freepiStats({ force, ttlMs: FP.walletRefreshSec ? FP.walletRefreshSec() * 1000 : undefined })
      ]);
      const map = {};
      for (const p of (prov && prov.providers) || []) map[p.id] = p;
      S.meta.usage = map;
      S.meta.freepiStats = st || null;
    } catch {
      S.meta.usage = S.meta.usage || {};
    }
    renderWallet();
    // Hệ số mới có thể đổi badge trong danh sách đang mở.
    if (state.open) renderRows();
  };

  // ------------------------------------------------------------ mở / đóng

  // Trong một lần mở app, danh sách model chỉ được đọc từ pi MỘT lần: lần mở menu
  // đầu tiên phải mở /model, lật trang và đi qua từng dòng để lấy nhãn giá (vài
  // giây); các lần sau hiện ngay từ S.meta.modelCache, không gửi phím nào vào PTY.
  FP.openModelMenu = async function () {
    if (state.open) { closeModelMenu(); return; }
    const tab = FP.activeTab();
    if (!tab) return;
    state.open = true;
    state.filter = '';
    $('modelSearch').value = '';
    if ($('modelSearch').placeholder === 'Danh sách model từ nhà cung cấp đã lưu') {
      $('modelSearch').placeholder = 'Tìm nhanh model hoặc provider…';
    }
    popEl().hidden = false;
    $('modelChip').classList.add('on');
    $('modelList').scrollTop = 0;
    $('modelSearch').focus();

    const runCache = S.meta.modelCache;
    if (Array.isArray(runCache) && runCache.length) {
      state.rows = runCache.slice();
      state.waiting = false;
      renderRows();
      return;
    }

    // Chưa đọc trong lần chạy này: hiện danh sách cũ (nếu có) rồi đọc một lần —
    // và chỉ một lần, vì main đã cache lại danh sách cho cả lần chạy app.
    state.rows = (state.cache || []).slice();
    state.waiting = !state.rows.length;
    renderRows();

    const res = await window.freePi.modelList(tab.id);
    state.waiting = false;
    if (!state.open) return;
    const fresh = (res && res.ok && res.models ? res.models : []).map(m => ({ ...m, pending: false }));
    // complete === false: pi báo chưa tải xong catalog ⇒ chỉ hiện tạm, không cache.
    const complete = !(res && res.ok && res.complete === false);
    if (fresh.length) {
      state.rows = fresh;
      state.cache = fresh.slice();
      S.meta.modelCache = complete ? fresh.slice() : null;   // dùng cho lần mở menu sau
      state.incomplete = !complete;
    } else {
      state.incomplete = false;
    }
    S.meta.menuTotal = res && res.total ? res.total : state.rows.length;
    // Nguồn 'providers' = không đọc được catalog FreePi, đang liệt kê provider tự thêm.
    // Nói rõ ngay trong ô tìm để không ai tưởng picker thiếu model.
    if (res && res.source === 'providers') {
      $('modelSearch').placeholder = 'Danh sách model từ nhà cung cấp đã lưu';
    }
    renderRows();
  };

  function closeModelMenu() {
    if (!state.open) return;
    state.open = false;
    state.waiting = false;
    state.rows = [];
    state.incomplete = false;
    popEl().hidden = true;
    $('modelChip').classList.remove('on');
    $('input').focus();
  }
  FP.closeModelMenu = closeModelMenu;

  $('modelChip').addEventListener('click', () => FP.openModelMenu());
  $('modelSearch').addEventListener('input', e => { state.filter = e.target.value; renderRows(); });
  $('modelSearch').addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.preventDefault(); closeModelMenu(); return; }
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const q = state.filter.trim().toLowerCase();
    const first = state.rows.find(r => !q || `${r.id} ${r.provider}`.toLowerCase().includes(q));
    if (first) chooseModel(first.provider, first.id);
  });

  $('modelList').addEventListener('click', e => {
    const row = e.target.closest('[data-ref]');
    if (!row) return;
    const [provider, ...rest] = row.dataset.ref.split('/');
    chooseModel(provider, rest.join('/'));
  });

  // Mở picker của pi (phạm vi "all") rồi gõ đúng provider/id — xem Tab.setModel.
  async function chooseModel(provider, id) {
    const tab = FP.activeTab();
    if (!tab) return;
    closeModelMenu();
    const shownRef = FP.displayModelRef ? FP.displayModelRef(`${provider}/${id}`) : `${provider}/${id}`;
    // Chỉ hiện thông báo "Đang đổi…" nếu IPC mất quá 280ms; trên tab API đổi model hoàn tất tức thì → chỉ hiện ĐÚNG 1 thông báo sạch!
    let slowTimer = setTimeout(() => {
      slowTimer = null;
      FP.toast(`Đang chuyển sang ${shownRef}…`, { id: 'model-switch', tone: 'info' });
    }, 280);
    const r = await window.freePi.setModel(`${provider}/${id}`, tab.id);
    if (slowTimer) clearTimeout(slowTimer);
    if (r && r.ok) {
      FP.toast(`Đã chọn model ${shownRef}`, { id: 'model-switch', tone: 'success' });
      // Nhãn Thinking/Effort đổi theo model mới.
      th.caps = null;
      th.ref = '';
      th.current = '';
      th.levels = [];
      FP.renderThinkChip();
      FP.restoreThinking();
    } else {
      S.meta.modelCache = null;
      state.cache = [];
      FP.toast('Không đổi được model — bấm Ctrl+R rồi thử lại hoặc kiểm tra Kết nối API', { id: 'model-switch', tone: 'error', ms: 5000 });
    }
  }

  $('modelProviders').addEventListener('click', () => { closeModelMenu(); FP.openProviders(); });

  document.addEventListener('click', e => {
    if (th.open) {
      const pop = $('thinkPop');
      if (!(pop && pop.contains(e.target)) && !$('thinkChip').contains(e.target)) FP.closeThinking();
    }
    if (!state.open) return;
    if (popEl().contains(e.target) || $('modelChip').contains(e.target)) return;
    closeModelMenu();
  });

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && state.open) { e.preventDefault(); closeModelMenu(); }
    if (e.key === 'Escape' && th.open) { e.preventDefault(); FP.closeThinking(); }
  });

  // ------------------------------------------------------------ providers dialog

  function slug(name) {
    return String(name || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  }

  function hostName(baseUrl) {
    try {
      const u = new URL(baseUrl);
      const parts = u.hostname.split('.').filter(Boolean);
      return slug(parts.slice(0, Math.max(1, parts.length - 1)).join('-'));
    } catch { return 'custom'; }
  }

  // Kết quả "Thử tất cả": id → { ok, status, error, ms, models }.
  // Để riêng ngoài S.meta.providers để lần refresh danh sách không xoá mất kết quả.
  const probeResults = new Map();
  let probing = false;

  function probeBadge(id) {
    const r = probeResults.get(id);
    if (!r) return '';
    if (r.running) return '<span class="pr-badge wait">đang thử…</span>';
    if (r.ok) return `<span class="pr-badge ok" title="HTTP ${r.status} · ${r.ms} ms">✓ ${r.models ?? '?'} model</span>`;
    const why = r.hint || r.error || 'lỗi';
    return `<span class="pr-badge err" title="${FP.esc(r.error || '')}">✗ ${FP.esc(why)}</span>`;
  }

  // Đoán nguyên nhân từ mã lỗi để người dùng khỏi phải đọc log.
  function probeHint(r) {
    if (!r) return '';
    if (r.status === 401 || r.status === 403) return 'key sai';
    if (r.status === 404) return 'sai đường dẫn';
    if (r.status === 429) return 'hết hạn mức';
    if (r.status === 503) return 'hàng đợi đầy';
    if (r.status >= 500) return 'lỗi máy chủ';
    const e = String(r.error || '');
    if (/ECONNREFUSED/i.test(e)) return 'cổng chết';
    if (/ENOTFOUND|EAI_AGAIN/i.test(e)) return 'không phân giải được';
    if (/timeout|aborted/i.test(e)) return 'quá giờ';
    if (/certificate|TLS|SSL/i.test(e)) return 'lỗi TLS';
    return e ? e.slice(0, 28) : 'lỗi không rõ';
  }

  const EYE_SHOW_SVG = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>';
  const EYE_HIDE_SVG = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" x2="22" y1="2" y2="22"/></svg>';
  const THINK_SPARK_SVG = '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z"/></svg>';
  const TRASH_SVG = '<svg viewBox="0 0 24 24" width="12.5" height="12.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>';

  let activeProvId = null;      // null = đang tạo nhà cung cấp mới
  let modelFilter = '';

  function modelFamClass(id) {
    const s = String(id || '').toLowerCase();
    if (/claude|sonnet|opus|haiku|fable/.test(s)) return 'fam-claude';
    if (/gpt|o1|o3|o4|codex/.test(s)) return 'fam-gpt';
    if (/gemini|carbon|neon/.test(s)) return 'fam-gemini';
    if (/qwen|deepseek|kimi|glm|minimax/.test(s)) return 'fam-cn';
    return 'fam-def';
  }

  function shortUrlHost(u) {
    try {
      const parsed = new URL(u);
      return parsed.host + (parsed.pathname && parsed.pathname !== '/' ? parsed.pathname : '');
    } catch { return String(u || '(chưa có URL)'); }
  }

  function renderProviders(data) {
    const list = $('provList');
    const providers = (data && data.providers) || [];
    const hasProviders = !!providers.length;
    $('provProbeAll').disabled = !hasProviders || probing;
    const cntBadge = $('provCountBadge');
    if (cntBadge) cntBadge.textContent = String(providers.length);

    if (!data?.ok) {
      list.innerHTML = '<div class="prov-nav-empty" role="alert">Không tải được danh sách.</div>';
      return;
    }
    if (!hasProviders) {
      list.innerHTML = '<div class="prov-nav-empty">Chưa có nhà cung cấp nào.<br>Điền thông tin ở bên phải để thêm mới.</div>';
      return;
    }
    list.innerHTML = providers.map(p => {
      const isSel = p.id === activeProvId;
      const pr = probeResults.get(p.id);
      let statPill = `<span class="pn-cnt">${p.models.length}</span>`;
      if (pr) {
        if (pr.running) statPill = '<span class="pn-badge wait">…</span>';
        else if (pr.ok) statPill = `<span class="pn-badge ok" title="HTTP ${pr.status} · ${pr.ms} ms">✓ ${pr.models ?? p.models.length}</span>`;
        else statPill = `<span class="pn-badge err" title="${FP.esc(pr.error || pr.hint || 'lỗi')}">✗</span>`;
      }
      const shownProvName = FP.displayProviderName ? FP.displayProviderName(p.name) : p.name;
      return `
      <div class="prov-nav-item${isSel ? ' sel' : ''}" data-edit="${FP.esc(p.id)}" data-prov="${FP.esc(p.id)}">
        <div class="pn-top">
          <span class="prov-dot ${p.hasKey ? 'ok' : 'warn'}" title="${p.hasKey ? 'Đã có API key' : 'Chưa có API key'}"></span>
          <span class="pn-name">${FP.esc(shownProvName)}</span>
          ${statPill}
          <button class="pn-del" data-del="${FP.esc(p.id)}" type="button" title="Xoá ${FP.esc(shownProvName)}">${TRASH_SVG}</button>
        </div>
        <div class="pn-sub">
          <span class="pn-host">${FP.esc(shortUrlHost(p.baseUrl))}</span>
          ${p.hasKey && p.keyMask ? `<span class="pn-key">${FP.esc(p.keyMask)}</span>` : '<span class="pn-key none">chưa có key</span>'}
        </div>
      </div>`;
    }).join('');
  }

  async function refreshProviders() {
    const data = await window.freePi.providers();
    S.meta.providers = data;
    if (data && data.file) {
      const f = $('modelsFile');
      if (f) { f.textContent = data.file; f.title = data.file; }
    }
    renderProviders(data);
    return data;
  }

  // Chuyển cột phải sang chế độ tạo mới nhà cung cấp
  function startNewProvider() {
    activeProvId = null;
    modelFilter = '';
    if ($('pfModelSearch')) $('pfModelSearch').value = '';
    $('pfName').value = '';
    $('pfBase').value = '';
    fillKey(null, null);
    probed = [];
    renderProbedModels([]);
    $('pfStatus').textContent = '';
    $('pfStatus').className = 'prov-status';
    if ($('provEdMode')) { $('provEdMode').textContent = 'Thêm mới'; $('provEdMode').classList.add('is-new'); }
    if ($('provEdTitle')) $('provEdTitle').textContent = 'Nhà cung cấp mới';
    if ($('pfDeleteCur')) $('pfDeleteCur').hidden = true;
    renderProviders(S.meta.providers);
    $('pfBase').focus();
  }

  // Nạp 1 nhà cung cấp đã lưu vào cột phải
  async function selectProvider(id) {
    const providers = (S.meta.providers && S.meta.providers.providers) || [];
    const p = providers.find(x => x.id === id);
    if (!p) { startNewProvider(); return; }
    activeProvId = p.id;
    modelFilter = '';
    if ($('pfModelSearch')) $('pfModelSearch').value = '';
    if ($('provEdMode')) { $('provEdMode').textContent = 'Đang chỉnh sửa'; $('provEdMode').classList.remove('is-new'); }
    if ($('provEdTitle')) $('provEdTitle').textContent = p.name || p.id;
    if ($('pfDeleteCur')) $('pfDeleteCur').hidden = false;
    $('pfBase').value = p.baseUrl || '';
    $('pfName').value = p.id;
    renderProviders(S.meta.providers);

    const k = await window.freePi.providerKey(id).catch(() => null);
    if (activeProvId !== p.id) return;
    fillKey(k, p);
    renderProbedModels(p.models.map(m => ({ id: m.id, api: m.api, contextWindow: m.contextWindow, maxTokens: m.maxTokens, checked: true, reasoning: m.reasoning === true })));
    const st = $('pfStatus');
    if (k && k.ok) {
      st.textContent = k.kind === 'none'
        ? 'Chưa có API key — dán key vào ô trên.'
        : k.kind === 'env'
          ? `Key lấy từ biến môi trường: ${k.key}`
          : k.kind === 'cmd'
            ? 'Key lấy từ lệnh shell (!…).'
            : `${p.models.length} model · key ${k.masked}`;
      st.className = 'prov-status';
    } else {
      st.textContent = `Không đọc được key: ${(k && k.error) || 'lỗi không rõ'}`;
      st.className = 'prov-status err';
    }
  }

  async function deleteProviderById(id) {
    if (!id) return;
    const ok = await FP.confirm({
      title: `Xoá kết nối “${id}”?`,
      message: `Nhà cung cấp "${id}" sẽ được gỡ khỏi models.json (bản sao lưu tự động lưu tại models.json.bak).`,
      okText: 'Xoá nhà cung cấp',
      cancelText: 'Huỷ',
      tone: 'danger'
    });
    if (!ok) return;
    const r = await window.freePi.removeProvider(id);
    if (r && r.ok) {
      FP.toast('Đã xoá nhà cung cấp');
      probeResults.delete(id);
      const data = await refreshProviders();
      const rest = (data && data.providers) || [];
      if (activeProvId === id) {
        if (rest.length) await selectProvider(rest[0].id);
        else startNewProvider();
      }
    } else {
      FP.toast((r && r.error) || 'Không xoá được', { tone: 'error' });
    }
  }

  // ------------------------------------------------------- key: điền / hiện / chép

  function fillKey(k, p) {
    const input = $('pfKey');
    const eye = $('pfKeyEye');
    const copy = $('pfKeyCopy');
    const has = !!(k && k.ok && (k.key || '').length);
    input.value = has ? k.key : '';
    input.type = 'password';
    if (eye) { eye.hidden = !has || k.kind !== 'text'; eye.innerHTML = EYE_SHOW_SVG; eye.title = 'Hiện key'; }
    if (copy) { copy.hidden = !has; }
    input.placeholder = has ? '' : (p && p.hasKey ? 'không đọc được key — dán lại' : 'sk-…');
  }

  $('pfKeyEye').addEventListener('click', () => {
    const input = $('pfKey');
    const eye = $('pfKeyEye');
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    eye.innerHTML = show ? EYE_HIDE_SVG : EYE_SHOW_SVG;
    eye.title = show ? 'Ẩn key' : 'Hiện key';
  });

  $('pfKeyCopy').addEventListener('click', async () => {
    const v = $('pfKey').value;
    if (!v) { FP.toast('Ô key đang trống'); return; }
    try {
      await navigator.clipboard.writeText(v);
      FP.toast('Đã sao chép API key', { tone: 'success' });
    } catch {
      $('pfKey').select();
      FP.toast('Chép tay: Ctrl+C');
    }
  });

  if ($('provFileBtn')) {
    $('provFileBtn').addEventListener('click', async () => {
      const pathStr = ($('modelsFile') && $('modelsFile').textContent || '').trim();
      if (!pathStr) return;
      try {
        await navigator.clipboard.writeText(pathStr);
        FP.toast('Đã sao chép đường dẫn models.json', { tone: 'success' });
      } catch {
        FP.toast(pathStr);
      }
    });
  }

  $('provProbeAll').addEventListener('click', async () => {
    if (probing) return;
    probing = true;
    const btn = $('provProbeAll');
    const label = $('provAllStatus');
    btn.disabled = true;
    const list = ((S.meta.providers && S.meta.providers.providers) || []).slice();
    for (const p of list) probeResults.set(p.id, { running: true });
    renderProviders(S.meta.providers);
    label.textContent = `Đang kiểm tra ${list.length} kết nối…`;
    label.className = 'prov-all-stat';
    await Promise.all(list.map(async p => {
      const t0 = Date.now();
      const k = await window.freePi.providerKey(p.id).catch(() => null);
      const key = k && k.ok ? k.key : '';
      const r = await window.freePi.probeProvider(p.baseUrl, key, true).catch(err => ({ ok: false, error: String((err && err.message) || err) }));
      const row = {
        ok: !!(r && r.ok),
        status: (r && r.status) || 0,
        error: (r && r.error) || '',
        ms: Date.now() - t0,
        models: (r && r.models && r.models.length) || 0
      };
      row.hint = probeHint(row);
      probeResults.set(p.id, row);
      renderProviders(S.meta.providers);
    }));
    const bad = list.filter(p => probeResults.get(p.id) && !probeResults.get(p.id).ok);
    label.textContent = bad.length
      ? `${list.length - bad.length}/${list.length} hoạt động · lỗi: ${bad.map(p => p.id).join(', ')}`
      : `${list.length}/${list.length} kết nối ổn định`;
    label.className = bad.length ? 'prov-all-stat err' : 'prov-all-stat ok';
    btn.disabled = false;
    probing = false;
  });

  FP.openProviders = async function () {
    $('providersDlg').hidden = false;
    $('provProbeAll').disabled = true;
    $('provList').innerHTML = '<div class="prov-nav-empty">Đang tải…</div>';
    const data = await refreshProviders();
    const list = (data && data.providers) || [];
    if (list.length) {
      const want = activeProvId && list.some(p => p.id === activeProvId) ? activeProvId : list[0].id;
      await selectProvider(want);
    } else {
      startNewProvider();
    }
  };
  function closeProviders() { $('providersDlg').hidden = true; }

  $('provClose').addEventListener('click', closeProviders);
  if ($('provCancel')) $('provCancel').addEventListener('click', closeProviders);
  if ($('provNewBtn')) $('provNewBtn').addEventListener('click', startNewProvider);
  if ($('pfDeleteCur')) $('pfDeleteCur').addEventListener('click', () => deleteProviderById(activeProvId));
  $('providersDlg').addEventListener('click', e => { if (e.target === $('providersDlg')) closeProviders(); });

  $('provList').addEventListener('click', async e => {
    const del = e.target.closest('[data-del]');
    if (del) {
      e.stopPropagation();
      await deleteProviderById(del.dataset.del);
      return;
    }
    const row = e.target.closest('[data-edit]');
    if (row) {
      await selectProvider(row.dataset.edit);
    }
  });

  // ------------------------------------------------------------ danh sách model kiểu Cursor

  let probed = [];

  function syncModelsHeader() {
    const active = probed.filter(m => m.checked).length;
    const cntEl = $('pfModelCount');
    if (cntEl) cntEl.textContent = probed.length ? `${active}/${probed.length} đang bật` : '0';
    const togBtn = $('pfToggleAll');
    if (togBtn) {
      togBtn.hidden = !probed.length;
      togBtn.textContent = active === probed.length ? 'Tắt tất cả' : 'Bật tất cả';
    }
  }

  function paintProbedModels() {
    const el = $('pfModels');
    syncModelsHeader();
    if (!probed.length) {
      el.innerHTML = `<div class="pf-models-empty">
        Chưa có danh sách model. Bấm <b>Kiểm tra &amp; tải danh sách model</b> để tự động lấy từ endpoint.
      </div>`;
      return;
    }
    const q = modelFilter.trim().toLowerCase();
    const items = probed.map((m, i) => ({ m, i })).filter(({ m }) => !q || String(m.id || '').toLowerCase().includes(q));
    if (!items.length) {
      el.innerHTML = '<div class="pf-models-empty">Không có model nào khớp từ khoá lọc.</div>';
      return;
    }
    el.innerHTML = items.map(({ m, i }) => `
      <div class="pf-model${m.checked ? ' on' : ''}">
        <span class="pf-m-left">
          <span class="fam-dot ${modelFamClass(m.id)}"></span>
          <span class="pf-mid" title="${FP.esc(m.id)}${m.contextWindow ? ' · ' + m.contextWindow + ' ctx / ' + (m.maxTokens || '?') + ' out' : ''}">${FP.esc(m.id)}</span>
        </span>
        <span class="pf-m-right">
          <select class="pf-api" data-api="${i}" title="Kiểu giao thức API">
            <option value="openai-completions"${m.api !== 'anthropic-messages' ? ' selected' : ''}>chat</option>
            <option value="anthropic-messages"${m.api === 'anthropic-messages' ? ' selected' : ''}>messages</option>
          </select>
          <label class="pf-think${m.reasoning ? ' on' : ''}" title="Bật nếu model hỗ trợ suy nghĩ (Reasoning / Effort)">
            <input type="checkbox" data-rz="${i}" ${m.reasoning ? 'checked' : ''}>
            ${THINK_SPARK_SVG}
            <span>Think</span>
          </label>
          <label class="pf-switch" title="Bật / tắt model trong Dominus">
            <input class="pf-ck" type="checkbox" data-mi="${i}" ${m.checked ? 'checked' : ''}>
            <span class="pf-sw-track"></span>
          </label>
        </span>
      </div>`).join('');
  }

  function renderProbedModels(models) {
    probed = models.map(m => ({ ...m, checked: m.checked !== false, reasoning: m.reasoning === true }));
    paintProbedModels();
  }

  if ($('pfModelSearch')) {
    $('pfModelSearch').addEventListener('input', e => {
      modelFilter = e.target.value || '';
      paintProbedModels();
    });
  }

  if ($('pfToggleAll')) {
    $('pfToggleAll').addEventListener('click', () => {
      if (!probed.length) return;
      const allOn = probed.every(m => m.checked);
      for (const m of probed) m.checked = !allOn;
      paintProbedModels();
    });
  }

  $('pfModels').addEventListener('change', e => {
    const cb = e.target.closest('[data-mi]');
    if (cb) {
      const i = Number(cb.dataset.mi);
      if (probed[i]) probed[i].checked = cb.checked;
      const row = cb.closest('.pf-model');
      if (row) row.classList.toggle('on', cb.checked);
      syncModelsHeader();
      return;
    }
    const sel = e.target.closest('[data-api]');
    if (sel) {
      const i = Number(sel.dataset.api);
      if (probed[i]) probed[i].api = sel.value;
      return;
    }
    const rz = e.target.closest('[data-rz]');
    if (rz) {
      const i = Number(rz.dataset.rz);
      if (probed[i]) probed[i].reasoning = rz.checked;
      const lbl = rz.closest('.pf-think');
      if (lbl) lbl.classList.toggle('on', rz.checked);
    }
  });

  // Preset chỉ điền Base URL/tên — bản build KHÔNG kèm key nào.
  $('pfPresetFosta').addEventListener('click', () => {
    activeProvId = null;
    if ($('provEdMode')) { $('provEdMode').textContent = 'Thêm mới'; $('provEdMode').classList.add('is-new'); }
    if ($('provEdTitle')) $('provEdTitle').textContent = 'Fosta (mới)';
    if ($('pfDeleteCur')) $('pfDeleteCur').hidden = true;
    $('pfBase').value = 'https://codex.fosta.app/v1';
    $('pfName').value = 'fosta';
    fillKey(null, null);
    $('pfKey').focus();
    $('pfStatus').textContent = 'Dán API key của bạn rồi bấm Kiểm tra.';
    $('pfStatus').className = 'prov-status';
    renderProbedModels([]);
    renderProviders(S.meta.providers);
  });

  $('pfProbe').addEventListener('click', async () => {
    const baseUrl = $('pfBase').value.trim();
    const key = $('pfKey').value.trim();
    const st = $('pfStatus');
    if (!baseUrl) { st.textContent = 'Nhập Base URL trước.'; st.className = 'prov-status err'; return; }
    st.textContent = 'Đang gọi GET /models…';
    st.className = 'prov-status';
    const r = await window.freePi.probeProvider(baseUrl, key);
    if (!r || !r.ok) {
      st.textContent = `Không lấy được danh sách model${r && r.status ? ' (HTTP ' + r.status + ')' : ''}: ${(r && r.error) || 'lỗi không rõ'}`;
      st.className = 'prov-status err';
      return;
    }
    if (!r.models.length) {
      st.textContent = 'Endpoint trả về 0 model — vẫn có thể lưu nhưng phải tự khai báo model.';
      st.className = 'prov-status err';
      return;
    }
    st.textContent = `OK · ${r.models.length} model từ ${r.url}`;
    st.className = 'prov-status ok';
    const dialects = (r.dialects || []).filter(d => d.exists).map(d => d.path);
    if (dialects.length) st.textContent += ` · ${dialects.join(', ')}`;
    if (!$('pfName').value.trim()) $('pfName').value = hostName(baseUrl);
    renderProbedModels(r.models);
  });

  $('pfSave').addEventListener('click', async () => {
    const baseUrl = $('pfBase').value.trim();
    const key = $('pfKey').value.trim();
    const name = $('pfName').value.trim() || hostName(baseUrl);
    const id = slug(name) || hostName(baseUrl);
    const st = $('pfStatus');
    if (!baseUrl) { st.textContent = 'Thiếu Base URL.'; st.className = 'prov-status err'; return; }
    const chosen = probed.filter(m => m.checked);
    if (!probed.length) {
      const ok = await FP.confirm({
        title: 'Chưa kiểm tra danh sách Model',
        message: 'Bạn chưa bấm “Kiểm tra & tải danh sách model”. Vẫn lưu nhà cung cấp này với danh sách model rỗng?',
        okText: 'Vẫn lưu',
        cancelText: 'Quay lại kiểm tra',
        tone: 'warn'
      });
      if (!ok) return;
    }
    const r = await window.freePi.saveProvider({
      id, name, baseUrl, apiKey: key, replace: true,
      models: chosen.map(m => ({ id: m.id, api: m.api, contextWindow: m.contextWindow, maxTokens: m.maxTokens, reasoning: m.reasoning === true }))
    });
    if (!r || !r.ok) { st.textContent = (r && r.error) || 'Không lưu được.'; st.className = 'prov-status err'; return; }
    S.meta.modelCache = null;
    activeProvId = id;
    await refreshProviders();
    await selectProvider(id);
    st.textContent = 'Đã lưu thành công — bấm Ctrl+R nếu tab chưa nạp model mới.';
    st.className = 'prov-status ok';
    FP.refreshUsage();
    FP.toast(`Đã lưu nhà cung cấp “${name}”`, { tone: 'success' });
  });

  // ------------------------------------------------------------ mức suy nghĩ

  // "Thinking" hay "Effort" là chuyện của MODEL, không phải của người dùng:
  // model tự quyết độ sâu (adaptive) → Effort; model ăn ngân sách token → Thinking.
  // Quy tắc nằm ở model-caps.js (main process), đây chỉ là chỗ hiển thị.
  const LEVEL_DESC = {
    off: 'không suy nghĩ',
    minimal: 'rất ngắn (~1k token)',
    low: 'nhẹ (~2k token)',
    medium: 'vừa (~8k token)',
    high: 'sâu (~16k token)',
    xhigh: 'rất sâu (~32k token)',
    max: 'tối đa'
  };

  const th = { open: false, caps: null, ref: '', levels: [], current: '', loading: false };

  function activeRef() {
    const tab = FP.activeTab();
    const v = FP.activeView();
    return v.model || (tab && tab.model) || '';
  }

  function splitRef(ref) {
    const s = String(ref || '');
    const i = s.indexOf('/');
    return i > 0 ? { provider: s.slice(0, i), id: s.slice(i + 1) } : null;
  }

  FP.thinkWord = caps => (caps && caps.register === 'thinking' ? 'Thinking' : 'Effort');

  // Năng lực tĩnh (catalog pi + models.json) không đổi trong một lần chạy, nên nhớ
  // theo "tab|model". Hàm vẽ chip là ĐỒNG BỘ: chỉ vẽ từ cache, chưa có thì ẩn và nạp
  // sau — nếu vẽ async thì mỗi lần toolbar cập nhật lại đè nhau, chip nhấp nháy sai.
  //
  // Ref (provider/model) do MAIN quyết: tab.model có thể rỗng khi phiên chưa ghi
  // model_change, và header của pi chỉ in tên hiển thị ("🔥 Particle-1"), không
  // phải ref — nên renderer không tự đoán.
  const capsCache = new Map();
  let lastRef = '';

  function capsKey(tab) {
    return tab ? `${tab.id}|${tab.model || ''}` : '';
  }

  function loadCaps(tab) {
    if (!tab) return;
    const key = capsKey(tab);
    window.freePi.thinkingCapsTab(tab.id).then(r => {
      if (!r || !r.caps) return;
      lastRef = r.ref || lastRef;
      capsCache.set(key, r.caps);
      if (capsKey(FP.activeTab()) === key) FP.renderThinkChip();
    }).catch(() => {});
  }

  FP.renderThinkChip = function () {
    const el = $('thinkChip');
    const lab = $('thinkLabel');
    if (!el || !lab) return;
    const tab = FP.activeTab();
    if (!tab) { el.hidden = true; return; }
    const key = capsKey(tab);
    if (!capsCache.has(key)) { el.hidden = true; loadCaps(tab); return; }
    const caps = capsCache.get(key);
    if (!caps || caps.register === 'none') { el.hidden = true; return; }
    el.hidden = false;
    const word = FP.thinkWord(caps);
    const level = (tab && tab.thinkingLevel) || th.current || '';
    lab.textContent = level ? `${word}: ${level}` : word;
    el.title = [
      `${word} — ${caps.register === 'effort'
        ? 'model tự quyết độ sâu, bạn chọn mức ưu tiên'
        : 'model ăn ngân sách token cho phần suy nghĩ'}`,
      caps.api ? `api: ${caps.api}` : '',
      `mức khai báo: ${(caps.levels || []).join(' · ') || '—'}`,
      caps.source === 'guess' ? '⚠ models.json chưa khai reasoning cho model này' : '',
      'Ctrl+Shift+T: xoay vòng mức'
    ].filter(Boolean).join('\n');
  };

  const THINK_BAR_RANK = { off: 0, minimal: 1, low: 2, medium: 3, high: 4, xhigh: 5, max: 5 };

  function thinkBarsHtml(level) {
    const active = THINK_BAR_RANK[level] ?? 2;
    let bars = '<span class="th-bars" aria-hidden="true">';
    for (let i = 1; i <= 5; i++) {
      bars += `<i class="${i <= active ? 'on' : ''}"></i>`;
    }
    bars += '</span>';
    return bars;
  }

  function renderThinkRows() {
    const list = $('thinkList');
    const caps = th.caps;
    if (th.loading) {
      list.innerHTML = `<div class="pop-empty">Đang kiểm tra các mức suy nghĩ…</div>`;
      return;
    }
    const CHK_SVG = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';
    let html = '';
    if (!th.levels.length) {
      html += `<div class="pop-empty">${caps && caps.register === 'none'
        ? 'Model này không dùng ngân sách suy nghĩ riêng (mặc định <b>off</b>).'
        : 'Không đọc được danh sách mức. Dùng Ctrl+Shift+T để xoay vòng.'}</div>`;
    } else {
      for (const level of th.levels) {
        const cur = level === th.current;
        html += `<div class="pop-row think-row${cur ? ' sel' : ''}" data-level="${FP.esc(level)}" title="${FP.esc(LEVEL_DESC[level] || '')}">
          ${thinkBarsHtml(level)}
          <span class="mid">${FP.esc(level)}</span>
          <span class="pf">${FP.esc(LEVEL_DESC[level] || '')}</span>
          <span class="ck">${cur ? CHK_SVG : ''}</span>
        </div>`;
      }
    }
    if (caps && caps.source === 'guess' && !caps.reasoning) {
      html += `<div class="pop-row think-fix" data-fix="1">
        <span class="ck">✦</span>
        <span class="mid">Bật chế độ suy nghĩ cho model này</span>
        <span class="pf">reasoning: true</span>
      </div>`;
    }
    list.innerHTML = html;
    if (caps) {
      const srcName = caps.source === 'catalog'
        ? 'Catalog Dominus'
        : caps.source === 'models.json'
        ? 'Cấu hình models.json'
        : caps.source === 'gateway'
        ? 'Gateway Dominus'
        : 'Tự động nhận diện';
      const parts = [caps.api ? String(caps.api) : '', srcName, 'Ctrl+Shift+T đổi nhanh'].filter(Boolean);
      $('thinkNote').textContent = parts.join(' · ');
    } else {
      $('thinkNote').textContent = '';
    }
  }

  async function loadLevels() {
    const tab = FP.activeTab();
    if (!tab) return;
    th.loading = true;
    renderThinkRows();
    const r = await window.freePi.thinkingLevels(tab.id);
    th.loading = false;
    if (r && r.ok) {
      th.levels = r.levels || [];
      th.current = r.current || '';
      if (r.caps) { th.caps = r.caps; capsCache.set(capsKey(tab), r.caps); }
    } else {
      th.levels = (th.caps && th.caps.levels) || [];
      th.current = (tab && tab.thinkingLevel) || '';
    }
    renderThinkRows();
    FP.renderThinkChip();
  }

  FP.openThinking = async function () {
    const pop = $('thinkPop');
    if (!pop) return;
    if (th.open) { FP.closeThinking(); return; }
    th.open = true;
    pop.hidden = false;
    $('thinkChip').classList.add('on');
    // Nhãn lấy từ cache; chưa có thì hỏi main một lần (rẻ, không mở picker).
    // Nhãn lấy từ cache; chưa có thì hỏi main một lần (rẻ, không mở picker).
    const tab0 = FP.activeTab();
    if (tab0 && !capsCache.has(capsKey(tab0))) {
      await new Promise(resolve => {
        window.freePi.thinkingCapsTab(tab0.id).then(r => {
          if (r && r.caps) { lastRef = r.ref || lastRef; capsCache.set(capsKey(tab0), r.caps); }
          resolve();
        }).catch(() => resolve());
      });
    }
    th.caps = (tab0 && capsCache.get(capsKey(tab0))) || th.caps;
    $('thinkHead').textContent = `Mức ${FP.thinkWord(th.caps)}`;
    renderThinkRows();
    await loadLevels();
  };

  FP.closeThinking = function () {
    const pop = $('thinkPop');
    if (pop) pop.hidden = true;
    th.open = false;
    const chip = $('thinkChip');
    if (chip) chip.classList.remove('on');
  };

  if ($('thinkChip')) $('thinkChip').addEventListener('click', e => { e.stopPropagation(); FP.openThinking(); });

  if ($('thinkList')) $('thinkList').addEventListener('click', async e => {
    const fix = e.target.closest('[data-fix]');
    const row = e.target.closest('[data-level]');
    const tab = FP.activeTab();
    if (fix && tab) {
      const k = splitRef(lastRef) || splitRef(activeRef());
      if (!k) return;
      // Claude 4.6 trở lên dùng adaptive thinking — pi phải biết điều đó, nếu không sẽ
      // gửi budget_tokens và bị 400 (xem model-caps.js).
      const claudeAdaptive = /^claude-(opus-(4-[6-9]|5)|sonnet-(4-6|5)|haiku-5|fable|mythos)/i.test(k.id);
      const patch = { reasoning: true };
      if (claudeAdaptive) patch.compat = { forceAdaptiveThinking: true };
      const r = await window.freePi.declareThinking(k.provider, k.id, patch);
      if (!r || !r.ok) { FP.toast((r && r.error) || 'Không ghi được models.json'); return; }
      th.caps = r.caps || th.caps;
      capsCache.set(capsKey(tab), r.caps || th.caps);
      S.meta.providers = null;
      FP.toast('Đã bật chế độ suy nghĩ — khởi động lại tab (Ctrl+R) để Dominus nạp lại');
      renderThinkRows();
      FP.renderThinkChip();
      return;
    }
    if (!row || !tab) return;
    const level = row.dataset.level;
    const r = await window.freePi.setThinking(tab.id, level, false);
    if (r && r.ok) {
      th.current = r.level || level;
      renderThinkRows();
      FP.renderThinkChip();
      FP.toast(`${FP.thinkWord(th.caps)}: ${th.current}`);
    } else {
      FP.toast(`Không đặt được mức: ${(r && (r.reason || r.level)) || 'lỗi'}`);
    }
  });

  if ($('thinkDefault')) $('thinkDefault').addEventListener('click', async () => {
    const tab = FP.activeTab();
    if (!tab || !th.current) return;
    const r = await window.freePi.setThinking(tab.id, th.current, true);
    FP.toast(r && r.ok ? `Mặc định khi mở app: ${r.level}` : `Không lưu được mặc định: ${(r && r.reason) || 'lỗi'}`);
  });

  // Xoay vòng bằng phím: đi qua pi (Shift+Tab) nên không phụ thuộc việc đọc popup.
  FP.cycleThinking = async function () {
    const tab = FP.activeTab();
    if (!tab) return;
    const r = await window.freePi.cycleThinking(tab.id);
    if (r && r.ok) { th.current = r.level || ''; FP.renderThinkChip(); FP.toast(`${FP.thinkWord(th.caps)}: ${th.current}`); }
    else FP.toast(r && r.reason === 'unsupported' ? 'Model này không hỗ trợ suy nghĩ' : 'Không xoay được mức');
  };

  // Đặt lại mức đã nhớ cho model vừa chọn. Pi tự reset mức mỗi lần đổi model
  // (agent-session.js: _getThinkingLevelForModelSwitch), nên phải nhớ ở phía GUI.
  // Chưa biết model có hỗ trợ không → chỉ thử, hỏng thì im.
  FP.restoreThinking = async function () {
    const tab = FP.activeTab();
    if (!tab) return;
    const key = capsKey(tab);
    let caps = capsCache.get(key) || null;
    if (!caps) {
      try {
        const r = await window.freePi.thinkingCapsTab(tab.id);
        if (r && r.caps) { lastRef = r.ref || lastRef; caps = r.caps; capsCache.set(key, caps); }
      } catch { caps = null; }
    }
    const k = splitRef(lastRef);
    if (!caps || caps.register === 'none' || !k) return;
    const saved = ((S.meta.settings && S.meta.settings.thinkingLevelByModel) || {})[lastRef];
    if (!saved) return;
    if (Array.isArray(caps.levels) && caps.levels.length && !caps.levels.includes(saved)) return;
    await window.freePi.setThinking(tab.id, saved, false);
    th.current = saved;
    FP.renderThinkChip();
  };

  // Trạng thái proxy hàng đợi (Bansos): lấy lúc mở app và theo dõi thay đổi.
  if ($('walletMode')) $('walletMode').addEventListener('click', e => { e.preventDefault(); FP.toggleWalletMode(); });
})(window.FP);
