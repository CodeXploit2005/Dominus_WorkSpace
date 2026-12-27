// Renderer — Hệ thống Giao diện Thông minh Dominus:
//   · Đồng bộ chuyển cảnh Dark ↔ Light ↔ Dịu ↔ Tự động theo Windows bằng Circular View Transition (420ms)
//   · AI UI Studio: biến đổi giao diện bằng câu lệnh tự nhiên tiếng Việt/Anh, đề xuất theo ngữ cảnh,
//     chế độ Xem trước trực tiếp (Live Preview), Áp dụng & Lưu, Lưu mẫu riêng, và Hoàn tác 1 bấm (Rollback)
//   · Adaptive UI Engine: cảm biến FPS 60fps, mật độ cửa sổ, nhịp AI, và công tắc Tự biến hình Workspace
window.FP = window.FP || {};

(function (FP) {
  const S = FP.S;
  const $ = id => document.getElementById(id);

  const THEMES = [
    { id: 'dark', name: 'Tối', note: 'Obsidian sâu' },
    { id: 'light', name: 'Sáng', note: 'trắng dịu, chữ đậm' },
    { id: 'dim', name: 'Dịu', note: 'xám xanh, đỡ chói' },
    { id: 'auto', name: 'Tự động', note: 'theo Windows' }
  ];

  const ACCENTS = [
    { id: 'aurora', name: 'Ngân Hà', swatch: 'linear-gradient(135deg,#6366f1,#a855f7,#38bdf8)' },
    { id: 'emerald', name: 'Ngọc Lục Bảo', swatch: 'linear-gradient(135deg,#10b981,#14b8a6,#06b6d4)' },
    { id: 'ocean', name: 'Đại Dương', swatch: 'linear-gradient(135deg,#0284c7,#38bdf8,#6366f1)' },
    { id: 'amber', name: 'Hổ Phách', swatch: 'linear-gradient(135deg,#f59e0b,#f97316,#fbbf24)' },
    { id: 'rose', name: 'Hồng Ngọc', swatch: 'linear-gradient(135deg,#ec4899,#f43f5e,#a855f7)' },
    { id: 'mono', name: 'Tối Giản', swatch: 'linear-gradient(135deg,#64748b,#94a3b8,#cbd5e1)' }
  ];

  const CURATED_PRESETS = [
    {
      id: 'obsidian-pro',
      name: 'Obsidian Pro',
      desc: 'Tối sâu · Ngân Hà · VIP 60fps',
      swatch: 'linear-gradient(135deg,#0e1018 35%,#6366f1 70%,#38bdf8 100%)',
      patch: { theme: 'dark', accent: 'aurora', radius: 'balanced', surface: 'obsidian', scale: 'normal', motion: 'vivid', vibrancy: 'normal' }
    },
    {
      id: 'emerald-deep',
      name: 'Ngọc Lục Bảo',
      desc: 'Tối kính mờ · Ngọc lam · Sắc nét',
      swatch: 'linear-gradient(135deg,#071916 35%,#10b981 72%,#22d3ee 100%)',
      patch: { theme: 'dark', accent: 'emerald', radius: 'sharp', surface: 'glass', scale: 'normal', motion: 'vivid', vibrancy: 'vivid' }
    },
    {
      id: 'apple-daylight',
      name: 'Ánh Sáng Tinh Khôi',
      desc: 'Nền Sáng · Đại dương · Bo tròn mềm',
      swatch: 'linear-gradient(135deg,#f4f7fc 40%,#0284c7 75%,#6366f1 100%)',
      patch: { theme: 'light', accent: 'ocean', radius: 'soft', surface: 'obsidian', scale: 'normal', motion: 'auto', vibrancy: 'normal' }
    },
    {
      id: 'cyber-prism',
      name: 'Ngân Hà Rực Rỡ',
      desc: 'Hồng ngọc · Sắc cạnh · Rực rỡ',
      swatch: 'linear-gradient(135deg,#150b1d 35%,#ec4899 68%,#8b5cf6 100%)',
      patch: { theme: 'dark', accent: 'rose', radius: 'sharp', surface: 'glass', scale: 'compact', motion: 'vivid', vibrancy: 'vivid' }
    },
    {
      id: 'warm-focus',
      name: 'Tập Trung Đêm Khuya',
      desc: 'Nền Dịu · Hổ phách ấm · Dễ đọc',
      swatch: 'linear-gradient(135deg,#171e27 38%,#f59e0b 75%,#fb923c 100%)',
      patch: { theme: 'dim', accent: 'amber', radius: 'balanced', surface: 'obsidian', scale: 'relaxed', motion: 'balanced', vibrancy: 'calm' }
    },
    {
      id: 'linear-mono',
      name: 'Linear Tối Giản',
      desc: 'Theo Windows · Đơn sắc · Viền nét',
      swatch: 'linear-gradient(135deg,#181b22 48%,#e2e8f0 52%)',
      patch: { theme: 'auto', accent: 'mono', radius: 'sharp', surface: 'contrast', scale: 'compact', motion: 'balanced', vibrancy: 'calm' }
    }
  ];

  const MOTION_MODES = ['auto', 'vivid', 'balanced', 'reduced'];
  const VIBRANCY_MODES = ['normal', 'vivid', 'calm'];
  const RADIUS_MODES = ['sharp', 'balanced', 'soft'];
  const SURFACE_MODES = ['obsidian', 'glass', 'contrast'];
  const SCALE_MODES = ['compact', 'normal', 'relaxed'];
  const LEGACY_THEMES = { contrast: 'dim', system: 'auto' };

  const DESIGN_DEFAULT = {
    theme: 'dark',
    accent: 'aurora',
    radius: 'balanced',
    surface: 'obsidian',
    scale: 'normal',
    motion: 'auto',
    vibrancy: 'normal',
    autoMorph: true
  };

  const normalizeTheme = id => {
    const key = String(id == null ? '' : id);
    if (THEMES.some(t => t.id === key)) return key;
    return LEGACY_THEMES[key] || 'dark';
  };

  const pickValid = (val, list, fallback) => (list.includes(val) ? val : fallback);

  function normalizeDesign(raw = {}) {
    const src = raw || {};
    return {
      theme: normalizeTheme(src.theme ?? DESIGN_DEFAULT.theme),
      accent: ACCENTS.some(a => a.id === src.accent) ? src.accent : DESIGN_DEFAULT.accent,
      radius: pickValid(src.radius, RADIUS_MODES, DESIGN_DEFAULT.radius),
      surface: pickValid(src.surface, SURFACE_MODES, DESIGN_DEFAULT.surface),
      scale: pickValid(src.scale, SCALE_MODES, DESIGN_DEFAULT.scale),
      motion: pickValid(src.motion, MOTION_MODES, DESIGN_DEFAULT.motion),
      vibrancy: pickValid(src.vibrancy, VIBRANCY_MODES, DESIGN_DEFAULT.vibrancy),
      autoMorph: src.autoMorph === undefined ? DESIGN_DEFAULT.autoMorph : !!src.autoMorph
    };
  }

  let choice = 'dark';
  let resolved = 'dark';
  let previousDark = 'dark';
  let motionPref = 'auto';
  let motionEffective = 'vivid';
  let vibrancyPref = 'normal';
  let accentPref = 'aurora';
  let radiusPref = 'balanced';
  let surfacePref = 'obsidian';
  let scalePref = 'normal';
  let autoMorphPref = true;

  let currentFps = 60;
  let currentDensity = 'spacious';
  let currentMood = 'idle';
  let activeDialogTab = 'general'; // 'general' | 'studio'

  // Trạng thái Xem trước trực tiếp (Safe Self-Evolving Preview → Apply / Rollback)
  let previewSession = null; // { before: Design, next: Design, label: string, tags: string[] }
  let designHistory = [];    // tối đa 8 bản lưu gần nhất để Hoàn tác 1 bấm ngay cả sau khi đã Áp dụng
  let customPresets = [];    // [{ id, name, patch }]
  let smartSuggestCursor = 0;

  const settings = () => (S.meta && S.meta.settings) || {};
  const prefersLightMQ = typeof window !== 'undefined' && window.matchMedia
    ? window.matchMedia('(prefers-color-scheme: light)')
    : null;
  const prefersReducedMQ = typeof window !== 'undefined' && window.matchMedia
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : null;

  function resolveTheme(id) {
    const c = normalizeTheme(id);
    if (c === 'auto') return (prefersLightMQ && prefersLightMQ.matches) ? 'light' : 'dark';
    return c;
  }

  function currentDesign() {
    return {
      theme: choice,
      accent: accentPref,
      radius: radiusPref,
      surface: surfacePref,
      scale: scalePref,
      motion: motionPref,
      vibrancy: vibrancyPref,
      autoMorph: autoMorphPref
    };
  }

  FP.themes = () => THEMES;
  FP.accents = () => ACCENTS;
  FP.themeChoice = () => choice;
  FP.themeResolved = () => resolved;
  FP.normalizeTheme = normalizeTheme;
  FP.currentDesign = currentDesign;
  FP.isAutoMorphEnabled = () => !!autoMorphPref;

  // ---------------------------------------------------------------- áp dụng đồng bộ lên DOM + View Transition

  function commitDesignDom(nextDesign) {
    const d = normalizeDesign(nextDesign);
    const nextResolved = resolveTheme(d.theme);
    choice = d.theme;
    resolved = nextResolved;
    if (resolved !== 'light') previousDark = resolved;

    accentPref = d.accent;
    radiusPref = d.radius;
    surfacePref = d.surface;
    scalePref = d.scale;
    motionPref = d.motion;
    vibrancyPref = d.vibrancy;
    autoMorphPref = d.autoMorph;

    const root = document.documentElement;
    root.dataset.theme = resolved;
    root.dataset.themeChoice = choice;
    root.dataset.accent = accentPref;
    root.dataset.radius = radiusPref;
    root.dataset.surface = surfacePref;
    root.dataset.scale = scalePref;
    root.dataset.automorph = autoMorphPref ? 'on' : 'off';

    const toggle = $('themeToggle');
    if (toggle) {
      const nextTarget = resolved === 'light' ? previousDark : 'light';
      const targetName = (THEMES.find(t => t.id === nextTarget) || THEMES[0]).name;
      toggle.title = `Chuyển sang giao diện ${targetName}`;
      toggle.setAttribute('aria-label', toggle.title);
    }

    syncAdaptiveAttrs();
    if (typeof FP.syncThemeDialog === 'function') FP.syncThemeDialog();
    if (typeof FP.syncMorphWorkspace === 'function') FP.syncMorphWorkspace();
    // Trì hoãn IPC cập nhật thanh tiêu đề Win32 DWM sang macrotask kế tiếp để không chặn khung hình View Transition
    setTimeout(() => {
      try { window.freePi.applyThemeWindow(resolved); } catch {}
      window.dispatchEvent(new CustomEvent('dominus:design-change', { detail: { design: currentDesign(), resolved } }));
    }, 0);
  }

  let themeSwitchCleanupTimer = null;

  function runSynchronizedVisualTransition(applyFn, origin, forceAnimate) {
    const root = document.documentElement;
    if (themeSwitchCleanupTimer) {
      clearTimeout(themeSwitchCleanupTimer);
      themeSwitchCleanupTimer = null;
    }
    // Khoá toàn bộ CSS transition lẻ tẻ trên hàng trăm phần tử con để sóng tròn Sáng ↔ Tối bung mượt 60fps không giật
    root.classList.add('theme-switching');
    const releaseLock = () => {
      if (themeSwitchCleanupTimer) {
        clearTimeout(themeSwitchCleanupTimer);
        themeSwitchCleanupTimer = null;
      }
      requestAnimationFrame(() => root.classList.remove('theme-switching'));
    };

    const allowAnim = !document.hidden &&
      motionEffective !== 'reduced' &&
      !(prefersReducedMQ && prefersReducedMQ.matches) &&
      typeof document.startViewTransition === 'function' &&
      forceAnimate;

    if (!allowAnim) {
      applyFn();
      themeSwitchCleanupTimer = setTimeout(releaseLock, 40);
      return;
    }

    const x = origin && Number.isFinite(origin.x) ? Math.round(origin.x) : Math.round(window.innerWidth - 52);
    const y = origin && Number.isFinite(origin.y) ? Math.round(origin.y) : 56;
    const endRadius = Math.ceil(
      Math.hypot(
        Math.max(x, window.innerWidth - x),
        Math.max(y, window.innerHeight - y)
      )
    );

    try {
      // Khôi phục hiệu ứng sóng tròn lan tỏa từ nút Mặt trời / Mặt trăng (đã tối ưu 0% blur động nên siêu mượt)
      const transition = document.startViewTransition(() => { applyFn(); });
      themeSwitchCleanupTimer = setTimeout(releaseLock, 460);
      if (transition && transition.ready && typeof transition.ready.then === 'function') {
        transition.ready.then(() => {
          document.documentElement.animate(
            {
              clipPath: [
                `circle(0px at ${x}px ${y}px)`,
                `circle(${endRadius}px at ${x}px ${y}px)`
              ]
            },
            {
              duration: 380,
              easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
              pseudoElement: '::view-transition-new(root)'
            }
          );
        }).catch(() => {});
      }
      if (transition && transition.finished && typeof transition.finished.then === 'function') {
        transition.finished.then(releaseLock, releaseLock);
      }
    } catch {
      applyFn();
      themeSwitchCleanupTimer = setTimeout(releaseLock, 40);
    }
  }

  function persistDesign(d) {
    const patch = {
      theme: d.theme,
      uiMotion: d.motion,
      uiVibrancy: d.vibrancy,
      uiDesign: d,
      uiHistory: designHistory.slice(0, 8),
      uiPresets: customPresets.slice(0, 12)
    };
    S.meta.settings = { ...settings(), ...patch };
    try { window.freePi.setSettings(patch); } catch {}
  }

  function pushHistorySnapshot(snapshot, label) {
    if (!snapshot) return;
    const snap = normalizeDesign(snapshot);
    const sig = JSON.stringify(snap);
    if (designHistory[0] && JSON.stringify(designHistory[0].design) === sig) return;
    designHistory.unshift({
      id: `h_${Date.now().toString(36)}`,
      at: Date.now(),
      label: label || describeDesignShort(snap),
      design: snap
    });
    if (designHistory.length > 8) designHistory = designHistory.slice(0, 8);
  }

  // ---------------------------------------------------------------- API công khai cho chủ đề & AI UI Studio

  FP.applyTheme = function (id, opts = {}) {
    const nextChoice = normalizeTheme(id);
    const nextResolved = resolveTheme(nextChoice);
    const nextDesign = { ...currentDesign(), theme: nextChoice };
    const shouldAnim = opts.animate !== false && nextResolved !== resolved && (!!opts.origin || opts.animate === true);
    runSynchronizedVisualTransition(() => commitDesignDom(nextDesign), opts.origin || null, shouldAnim);
    if (opts.persist) persistDesign(nextDesign);
    return nextChoice;
  };

  FP.cycleTheme = function () {
    const i = THEMES.findIndex(t => t.id === choice);
    const next = THEMES[(i + 1) % THEMES.length].id;
    FP.applyTheme(next, { persist: true, animate: true });
    FP.toast(`Giao diện: ${THEMES.find(t => t.id === next).name}`);
    return next;
  };

  const toggle = $('themeToggle');
  if (toggle) {
    toggle.addEventListener('click', e => {
      const rect = toggle.getBoundingClientRect();
      const origin = {
        x: e && e.clientX ? e.clientX : rect.left + rect.width / 2,
        y: e && e.clientY ? e.clientY : rect.top + rect.height / 2
      };
      FP.applyTheme(resolved === 'light' ? previousDark : 'light', { persist: true, origin });
    });
  }

  if (prefersLightMQ) {
    prefersLightMQ.addEventListener('change', () => {
      if (choice === 'auto') {
        const nextDesign = currentDesign();
        runSynchronizedVisualTransition(() => commitDesignDom(nextDesign), null, true);
      }
    });
  }

  // Mô tả ngắn gọn các thuộc tính của một bộ giao diện để hiển thị cho người dùng dễ hiểu
  function describeDesignTags(d) {
    const tags = [];
    const th = THEMES.find(t => t.id === d.theme);
    const ac = ACCENTS.find(a => a.id === d.accent);
    if (th) tags.push(`Nền ${th.name}`);
    if (ac) tags.push(ac.name);
    if (d.radius === 'sharp') tags.push('Sắc cạnh');
    else if (d.radius === 'soft') tags.push('Bo mềm');
    if (d.surface === 'glass') tags.push('Kính mờ');
    else if (d.surface === 'contrast') tags.push('Viền nét');
    if (d.scale === 'compact') tags.push('Gọn');
    else if (d.scale === 'relaxed') tags.push('Chữ thoáng');
    if (d.motion === 'vivid') tags.push('VIP 60fps');
    else if (d.motion === 'reduced') tags.push('Tĩnh');
    else if (d.motion === 'balanced') tags.push('Mượt nhẹ');
    if (d.vibrancy === 'vivid') tags.push('Rực rỡ');
    else if (d.vibrancy === 'calm') tags.push('Dịu mắt');
    return tags;
  }

  function describeDesignShort(d) {
    return describeDesignTags(d).slice(0, 4).join(' · ');
  }

  // Trình biên dịch ngôn ngữ tự nhiên (Tiếng Việt có/không dấu & Tiếng Anh) → Bộ thiết kế đồng bộ
  function foldVi(str) {
    return String(str || '')
      .toLowerCase()
      .replace(/đ/g, 'd')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  FP.compileUiCommand = function (rawPrompt) {
    const s = foldVi(rawPrompt);
    const base = previewSession ? previewSession.before : currentDesign();
    const patch = {};
    const reasons = [];

    if (!s) return { patch: {}, reasons: [], label: '' };

    // 1. Khớp nhanh preset nổi tiếng nếu nhắc trực tiếp
    if (/\b(apple|daylight|tinh khoi|mac|macos)\b/.test(s)) {
      Object.assign(patch, CURATED_PRESETS.find(p => p.id === 'apple-daylight').patch);
      reasons.push('Phong cách Ánh Sáng Tinh Khôi');
    } else if (/\b(cyber|cyberpunk|neon|ruc lua|boc lua)\b/.test(s)) {
      Object.assign(patch, CURATED_PRESETS.find(p => p.id === 'cyber-prism').patch);
      reasons.push('Phong cách Ngân Hà Rực Rỡ');
    } else if (/\b(linear|cursor|toi gian|minimal|zen)\b/.test(s)) {
      Object.assign(patch, CURATED_PRESETS.find(p => p.id === 'linear-mono').patch);
      reasons.push('Phong cách Linear Tối Giản');
    } else if (/\b(dem khuya|ban dem|am ap|night focus|tap trung dem)\b/.test(s)) {
      Object.assign(patch, CURATED_PRESETS.find(p => p.id === 'warm-focus').patch);
      reasons.push('Phong cách Tập Trung Đêm Khuya');
    }

    // 2. Chế độ nền Sáng / Tối / Dịu / Tự động
    if (/\b(tu dong|auto|he thong|windows|system)\b/.test(s)) {
      patch.theme = 'auto';
      reasons.push('Tự động theo Windows');
    } else if (/\b(diu|xam xanh|dim|do choi|em mat)\b/.test(s)) {
      patch.theme = 'dim';
      reasons.push('Nền Dịu đỡ chói');
    } else if (/\b(sang|light|trang|ban ngay|day)\b/.test(s)) {
      patch.theme = 'light';
      reasons.push('Nền Sáng sắc nét');
    } else if (/\b(toi|dark|den|obsidian|vu tru)\b/.test(s)) {
      patch.theme = 'dark';
      reasons.push('Nền Tối Obsidian');
    }

    // 3. Bảng màu chủ đạo (6 bảng màu đã hiệu chỉnh chuẩn Dark + Light)
    if (/\b(xanh ngoc|ngoc luc bao|luc bao|emerald|xanh la|mint|teal|rung|thien nhien)\b/.test(s)) {
      patch.accent = 'emerald';
      reasons.push('Bảng màu Ngọc Lục Bảo');
    } else if (/\b(dai duong|bien|xanh duong|xanh lam|ocean|sapphire|cyan|sky|xanh da troi)\b/.test(s)) {
      patch.accent = 'ocean';
      reasons.push('Bảng màu Đại Dương');
    } else if (/\b(ho phach|vang|cam|am|amber|gold|sunset|hoang hon)\b/.test(s)) {
      patch.accent = 'amber';
      reasons.push('Bảng màu Hổ Phách');
    } else if (/\b(hong|do|ruby|rose|magenta|tim hong|quyen ru)\b/.test(s)) {
      patch.accent = 'rose';
      reasons.push('Bảng màu Hồng Ngọc');
    } else if (/\b(don sac|trang den|xam|mono|monochrome|carbon|trung tinh)\b/.test(s)) {
      patch.accent = 'mono';
      reasons.push('Bảng màu Đơn Sắc');
    } else if (/\b(ngan ha|aurora|galaxy|tim|cau vong|indigo|gemini)\b/.test(s)) {
      patch.accent = 'aurora';
      reasons.push('Bảng màu Ngân Hà');
    }

    // 4. Độ bo góc
    if (/\b(vuong|sac canh|goc canh|sharp|phang|cung cap)\b/.test(s)) {
      patch.radius = 'sharp';
      reasons.push('Bo góc Sắc cạnh');
    } else if (/\b(bo tron|mem mai|tron|soft|fluid|mem)\b/.test(s)) {
      patch.radius = 'soft';
      reasons.push('Bo tròn Mềm mại');
    } else if (/\b(bo vua|can bang)\b/.test(s)) {
      patch.radius = 'balanced';
    }

    // 5. Chất liệu bề mặt
    if (/\b(kinh mo|kinh|trong suot|glass|blur|pha le)\b/.test(s)) {
      patch.surface = 'glass';
      reasons.push('Chất liệu Kính mờ');
    } else if (/\b(tuong phan|vien ro|sac net|contrast|ro rang)\b/.test(s)) {
      patch.surface = 'contrast';
      reasons.push('Viền tương phản cao');
    } else if (/\b(dac|obsidian|chuan)\b/.test(s)) {
      patch.surface = 'obsidian';
    }

    // 6. Cỡ chữ / Độ thoáng
    if (/\b(gon|sieu gon|chat|nho gon|compact|tap trung)\b/.test(s)) {
      patch.scale = 'compact';
      reasons.push('Bố cục Gọn tập trung');
    } else if (/\b(chu to|to hon|de doc|thoang|rong rai|relaxed|lon)\b/.test(s)) {
      patch.scale = 'relaxed';
      reasons.push('Chữ lớn dễ đọc');
    }

    // 7. Mức hiệu ứng & sắc độ
    if (/\b(tat hieu ung|tinh|khong chuyen dong|giam chuyen dong|reduced|tiet kiem pin|nhe may)\b/.test(s)) {
      patch.motion = 'reduced';
      reasons.push('Hiệu ứng Tĩnh nhẹ máy');
    } else if (/\b(muot nhe|hieu ung nhe|balanced)\b/.test(s)) {
      patch.motion = 'balanced';
      reasons.push('Hiệu ứng Mượt nhẹ');
    } else if (/\b(vip|song dong|chuyen dong manh|vivid|60fps)\b/.test(s)) {
      patch.motion = 'vivid';
      reasons.push('Hiệu ứng VIP 60fps');
    }

    if (/\b(ruc ro|dam mau|noi bat)\b/.test(s)) {
      patch.vibrancy = 'vivid';
      reasons.push('Sắc độ Rực rỡ');
    } else if (/\b(diu mat|nhat nhe|tinh lang|calm)\b/.test(s)) {
      patch.vibrancy = 'calm';
      reasons.push('Sắc độ Dịu mắt');
    }

    const merged = normalizeDesign({ ...base, ...patch });
    const changedKeys = Object.keys(patch);
    return {
      patch,
      design: merged,
      changedCount: changedKeys.length,
      reasons: reasons.length ? [...new Set(reasons)] : describeDesignTags(merged),
      label: String(rawPrompt || '').trim()
    };
  };

  function renderPreviewBar() {
    const bar = $('uiPreviewBar');
    if (!bar) return;
    if (!previewSession) {
      bar.hidden = true;
      return;
    }
    bar.hidden = false;
    const titleEl = $('uiPrevTitle');
    const tagsEl = $('uiPrevTags');
    if (titleEl) titleEl.textContent = previewSession.label || 'Đang xem trước giao diện mới';
    if (tagsEl) {
      tagsEl.innerHTML = (previewSession.tags || []).slice(0, 5)
        .map(t => `<span class="upb-chip">${FP.esc(t)}</span>`).join('');
    }
  }

  // Mở chế độ Xem trước trực tiếp an toàn (không ghi đè settings cho tới khi người dùng bấm Áp dụng)
  FP.previewUiDesign = function (patch, opts = {}) {
    const before = previewSession ? previewSession.before : currentDesign();
    const next = normalizeDesign({ ...before, ...(patch || {}) });
    const tags = opts.tags || describeDesignTags(next);
    previewSession = {
      before,
      next,
      label: opts.label || 'Xem trước biến đổi giao diện',
      tags
    };
    const shouldAnim = opts.animate !== false;
    runSynchronizedVisualTransition(() => commitDesignDom(next), opts.origin || null, shouldAnim);
    renderPreviewBar();
    if (opts.minimizeDialog) FP.closeTheme();
    return next;
  };

  // Áp dụng & lưu chính thức (có đẩy bản cũ vào lịch sử Hoàn tác 1 bấm)
  FP.applyUiDesign = function (patch, opts = {}) {
    const before = previewSession ? previewSession.before : currentDesign();
    const next = normalizeDesign(patch ? { ...before, ...patch } : (previewSession ? previewSession.next : currentDesign()));
    const label = opts.label || (previewSession && previewSession.label) || describeDesignShort(next);
    pushHistorySnapshot(before, `Trước khi đổi: ${describeDesignShort(before)}`);
    previewSession = null;
    renderPreviewBar();
    const shouldAnim = opts.animate !== false;
    runSynchronizedVisualTransition(() => commitDesignDom(next), opts.origin || null, shouldAnim);
    if (opts.persist !== false) persistDesign(next);
    if (opts.silent !== true) FP.toast(`Đã áp dụng giao diện: ${label}`, { tone: 'success' });
    return next;
  };

  // Huỷ xem trước hoặc Hoàn tác về bản trước đó trong 1 bấm
  FP.rollbackUiDesign = function (opts = {}) {
    if (previewSession) {
      const target = previewSession.before;
      previewSession = null;
      renderPreviewBar();
      runSynchronizedVisualTransition(() => commitDesignDom(target), opts.origin || null, true);
      FP.toast('Đã hoàn tác về giao diện trước đó');
      return true;
    }
    if (designHistory.length) {
      const prev = designHistory.shift();
      runSynchronizedVisualTransition(() => commitDesignDom(prev.design), opts.origin || null, true);
      persistDesign(prev.design);
      FP.toast(`Đã khôi phục: ${prev.label}`, { tone: 'success' });
      return true;
    }
    return false;
  };

  FP.resetUiDesign = function (opts = {}) {
    return FP.applyUiDesign(DESIGN_DEFAULT, {
      persist: true,
      origin: opts.origin || null,
      label: 'Dominus Mặc định'
    });
  };

  // Thực thi câu lệnh biến đổi giao diện bằng ngôn ngữ tự nhiên
  FP.runUiCommand = function (rawPrompt, opts = {}) {
    const compiled = FP.compileUiCommand(rawPrompt);
    if (!compiled.changedCount) {
      FP.toast('Chưa nhận diện rõ yêu cầu — thử gợi ý như: "xanh ngọc gọn gàng", "nền sáng Apple bo tròn", "tím ngân hà kính mờ"', { tone: 'warn', ms: 5500 });
      return false;
    }
    if (opts.apply) {
      FP.applyUiDesign(compiled.design, { persist: true, origin: opts.origin, label: compiled.label });
    } else {
      FP.previewUiDesign(compiled.design, {
        origin: opts.origin,
        label: `Xem trước: ${compiled.label}`,
        tags: compiled.reasons,
        minimizeDialog: !!opts.minimizeDialog
      });
    }
    return true;
  };

  // AI Đề xuất giao diện tối ưu theo giờ hiện tại, kích thước cửa sổ, FPS & chế độ làm việc
  FP.suggestSmartUi = function (opts = {}) {
    const hour = new Date().getHours();
    const isDay = hour >= 7 && hour <= 17;
    const isTight = (window.innerWidth || 1280) < 1120;
    const lowFps = currentFps < 45;
    const isMa = !!(FP.activeTab && FP.activeTab() && FP.activeTab().kind === 'multiagent');

    const candidates = [
      {
        label: isDay
          ? `AI đề xuất cho ban ngày (${hour}h) · Sáng sắc nét & dịu mắt`
          : `AI đề xuất cho buổi tối (${hour}h) · Ngọc Lục Bảo sâu mắt`,
        patch: isDay
          ? { theme: 'light', accent: 'ocean', radius: 'soft', surface: 'obsidian', scale: isTight ? 'compact' : 'normal', motion: lowFps ? 'balanced' : 'auto', vibrancy: 'normal' }
          : { theme: 'dark', accent: 'emerald', radius: 'sharp', surface: 'glass', scale: isTight ? 'compact' : 'normal', motion: lowFps ? 'balanced' : 'vivid', vibrancy: 'vivid' }
      },
      {
        label: isMa
          ? 'AI đề xuất cho Multi-Agent · Ngân Hà Rực Rỡ tối ưu quan sát dây'
          : 'AI đề xuất cho Tập trung sâu · Nền Dịu Hổ Phách đỡ mỏi mắt',
        patch: isMa
          ? { theme: 'dark', accent: 'aurora', radius: 'balanced', surface: 'glass', scale: 'compact', motion: lowFps ? 'balanced' : 'vivid', vibrancy: 'vivid' }
          : { theme: 'dim', accent: 'amber', radius: 'balanced', surface: 'obsidian', scale: 'relaxed', motion: 'balanced', vibrancy: 'calm' }
      },
      {
        label: 'AI đề xuất chuẩn tối giản Linear · Tự động bám Windows',
        patch: { theme: 'auto', accent: 'mono', radius: 'sharp', surface: 'contrast', scale: isTight ? 'compact' : 'normal', motion: 'auto', vibrancy: 'normal' }
      }
    ];

    const pick = candidates[smartSuggestCursor % candidates.length];
    smartSuggestCursor++;
    FP.previewUiDesign(pick.patch, {
      origin: opts.origin || null,
      label: pick.label,
      minimizeDialog: !!opts.minimizeDialog
    });
    return pick;
  };

  FP.saveCurrentPreset = async function () {
    const d = previewSession ? previewSession.next : currentDesign();
    const defName = describeDesignTags(d).slice(0, 2).join(' · ') || 'Mẫu của tôi';
    const name = await FP.ask({
      title: 'Lưu mẫu giao diện riêng',
      label: 'Đặt tên để chuyển đổi lại nhanh chỉ với 1 bấm:',
      value: defName,
      ok: 'Lưu mẫu'
    });
    if (!name || !name.trim()) return false;
    const item = {
      id: `p_${Date.now().toString(36)}`,
      name: name.trim().slice(0, 42),
      patch: normalizeDesign(d)
    };
    customPresets = [item, ...customPresets.filter(p => p.name !== item.name)].slice(0, 12);
    if (previewSession) {
      FP.applyUiDesign(d, { persist: true, silent: true });
    } else {
      persistDesign(d);
    }
    if (typeof FP.syncThemeDialog === 'function') FP.syncThemeDialog();
    FP.toast(`Đã lưu mẫu giao diện "${item.name}"`, { tone: 'success' });
    return true;
  };

  // ---------------------------------------------------------------- Adaptive UI Engine (FPS / Density / Mood / Auto-Morph)

  function syncAdaptiveAttrs() {
    const root = document.documentElement;
    if (motionPref === 'auto') {
      if (prefersReducedMQ && prefersReducedMQ.matches) motionEffective = 'reduced';
      else motionEffective = currentFps < 38 ? 'balanced' : 'vivid';
    } else {
      motionEffective = motionPref;
    }
    root.dataset.motion = motionEffective;
    root.dataset.motionPref = motionPref;
    root.dataset.vibrancy = vibrancyPref;
    root.dataset.density = currentDensity;
    root.dataset.uiMood = currentMood;

    const speedMult = currentMood === 'working' ? 0.68 : 1;
    root.style.setProperty('--fp-aurora-mult', String(speedMult));
    syncAdaptiveBadge();
  }

  FP.setUiMotion = function (mode, opts = {}) {
    const m = pickValid(mode, MOTION_MODES, 'auto');
    motionPref = m;
    syncAdaptiveAttrs();
    if (opts.persist !== false) persistDesign(currentDesign());
    if (typeof FP.syncThemeDialog === 'function') FP.syncThemeDialog();
    return m;
  };

  FP.setUiVibrancy = function (mode, opts = {}) {
    const v = pickValid(mode, VIBRANCY_MODES, 'normal');
    vibrancyPref = v;
    syncAdaptiveAttrs();
    if (opts.persist !== false) persistDesign(currentDesign());
    if (typeof FP.syncThemeDialog === 'function') FP.syncThemeDialog();
    return v;
  };

  FP.setAutoMorph = function (on, opts = {}) {
    autoMorphPref = !!on;
    document.documentElement.dataset.automorph = autoMorphPref ? 'on' : 'off';
    if (opts.persist !== false) persistDesign(currentDesign());
    if (typeof FP.syncMorphWorkspace === 'function') FP.syncMorphWorkspace();
    if (typeof FP.syncThemeDialog === 'function') FP.syncThemeDialog();
    window.dispatchEvent(new CustomEvent('dominus:automorph-change', { detail: { enabled: autoMorphPref } }));
    return autoMorphPref;
  };

  function measureDensity() {
    const w = window.innerWidth || 1280;
    const next = w < 880 ? 'tight' : (w < 1180 ? 'compact' : 'spacious');
    if (next !== currentDensity) {
      currentDensity = next;
      syncAdaptiveAttrs();
    }
  }

  function measureAiMood() {
    const st = $('state');
    let next = 'idle';
    if (st) {
      if (st.classList.contains('working') || st.classList.contains('busy') || st.classList.contains('boot')) next = 'working';
      else if (st.classList.contains('error') || st.classList.contains('err')) next = 'attention';
    }
    if (next !== currentMood) {
      currentMood = next;
      syncAdaptiveAttrs();
      if (typeof FP.syncMorphWorkspace === 'function') FP.syncMorphWorkspace();
    }
  }

  let fpsLowStreak = 0;
  function startFpsGuardian() {
    // Đo mẫu theo đợt ngắn (24 khung hình mỗi 12 giây) thay vì gọi rAF liên tục 24/7 để giải phóng GPU/CPU khi nghỉ
    const runProbeBurst = () => {
      if (document.hidden) return;
      let frames = 0;
      const start = performance.now();
      const sample = now => {
        if (document.hidden) return;
        frames++;
        if (frames < 24) {
          requestAnimationFrame(sample);
          return;
        }
        const dt = Math.max(1, now - start);
        const fps = Math.min(120, Math.round((frames * 1000) / dt));
        currentFps = fps;
        if (motionPref === 'auto') {
          if (fps < 38) {
            fpsLowStreak++;
            if (fpsLowStreak >= 2 && motionEffective !== 'balanced') syncAdaptiveAttrs();
          } else {
            fpsLowStreak = 0;
            if (fps >= 48 && motionEffective !== 'vivid') syncAdaptiveAttrs();
          }
        } else {
          syncAdaptiveBadge();
        }
      };
      requestAnimationFrame(sample);
    };
    setTimeout(runProbeBurst, 1200);
    setInterval(runProbeBurst, 12000);
  }

  function syncAdaptiveBadge() {
    const el = $('thAdaptLive');
    if (!el) return;
    const densName = currentDensity === 'spacious' ? 'Rộng' : currentDensity === 'compact' ? 'Gọn' : 'Siêu gọn';
    const motName = motionEffective === 'vivid' ? 'VIP 60fps' : motionEffective === 'balanced' ? 'Mượt nhẹ' : 'Tĩnh';
    const themeName = (THEMES.find(t => t.id === resolved) || THEMES[0]).name;
    const accName = (ACCENTS.find(a => a.id === accentPref) || ACCENTS[0]).name;
    el.textContent = `${currentFps} FPS · Bố cục ${densName} · ${motName} · ${themeName} (${accName})`;
  }

  FP.healLayout = function () {
    const body = document.querySelector('main.body');
    if (body) {
      const maxPanel = Math.max(320, Math.round(window.innerWidth * 0.42));
      const curG = parseInt(getComputedStyle(body).getPropertyValue('--graph-w'), 10);
      if (Number.isFinite(curG) && (curG > maxPanel || curG < 260)) {
        body.style.setProperty('--graph-w', `${Math.min(460, maxPanel)}px`);
      }
      const curT = parseInt(getComputedStyle(body).getPropertyValue('--term-w'), 10);
      if (Number.isFinite(curT) && (curT > maxPanel || curT < 280)) {
        body.style.setProperty('--term-w', `${Math.min(440, maxPanel)}px`);
      }
    }
    measureDensity();
    measureAiMood();
    syncAdaptiveAttrs();
    if (typeof FP.graphFit === 'function') FP.graphFit();
    try { window.freePi.applyThemeWindow(resolved); } catch {}
    const densName = currentDensity === 'spacious' ? 'Rộng' : currentDensity === 'compact' ? 'Gọn' : 'Siêu gọn';
    FP.toast(`Đã tự tối ưu bố cục & đồng bộ hiệu ứng (${currentFps} FPS · ${densName})`, { tone: 'success' });
  };

  FP.adaptiveState = () => ({
    choice, resolved, motionPref, motionEffective, vibrancyPref,
    accent: accentPref, radius: radiusPref, surface: surfacePref, scale: scalePref,
    autoMorph: autoMorphPref, previewing: !!previewSession,
    fps: currentFps, density: currentDensity, mood: currentMood
  });

  // ---------------------------------------------------------------- hình nền

  const BG_DEFAULT = { mode: 'off', path: '', url: '', name: '', fit: 'cover', blur: 0, dim: 45 };

  FP.chatBackground = () => ({ ...BG_DEFAULT, ...(settings().chatBackground || {}) });

  FP.applyChatBackground = function (cfg, opts = {}) {
    const bg = { ...BG_DEFAULT, ...(cfg || {}) };
    const layer = $('chatBg');
    const chat = $('chat');
    const on = bg.mode === 'image' && !!bg.url;
    const blur = Math.max(0, Math.min(30, Number(bg.blur) || 0));
    const veil = Math.max(0, Math.min(100, Number(bg.dim) || 0));
    const size = bg.fit === 'contain' ? 'contain' : (bg.fit === 'repeat' ? 'auto' : 'cover');
    const repeat = bg.fit === 'repeat' ? 'repeat' : 'no-repeat';
    const root = document.documentElement.style;
    root.setProperty('--chat-bg-image', on ? `url("${bg.url}")` : 'none');
    root.setProperty('--chat-bg-fit', size);
    root.setProperty('--chat-bg-repeat', repeat);
    root.setProperty('--chat-bg-blur', `${blur}px`);
    root.setProperty('--chat-veil', on ? String(veil / 100) : '0');
    if (layer) {
      layer.hidden = !on;
      layer.style.backgroundImage = '';
      layer.style.backgroundSize = '';
      layer.style.backgroundRepeat = '';
      layer.style.filter = '';
    }
    if (chat) chat.classList.toggle('has-bg', on);
    const maPanel = $('maPanel');
    if (maPanel) maPanel.classList.toggle('has-bg', on);
    if (opts.persist) {
      const next = on ? bg : { ...bg, mode: 'off' };
      S.meta.settings = { ...settings(), chatBackground: next };
      try { window.freePi.setSettings({ chatBackground: next }); } catch {}
    }
    if (typeof FP.syncThemeDialog === 'function') FP.syncThemeDialog();
    return on;
  };

  FP.chooseChatBackground = async function () {
    const r = await window.freePi.chooseBackground();
    if (!r || !r.ok) {
      if (r && r.error) FP.toast(r.error, 6000);
      return false;
    }
    const bg = { ...FP.chatBackground(), mode: 'image', path: r.path, url: r.url, name: r.name || '' };
    FP.applyChatBackground(bg, { persist: true });
    FP.toast('Đã đặt hình nền — dùng thanh "Lớp phủ tối" nếu chữ khó đọc', { tone: 'success' });
    return true;
  };

  FP.clearChatBackground = function () {
    const bg = { ...FP.chatBackground(), mode: 'off' };
    FP.applyChatBackground(bg, { persist: true });
    FP.toast('Đã bỏ hình nền');
  };

  // ---------------------------------------------------------------- nhịp số dư

  const REFRESH_DEFAULT = 60;

  FP.walletRefreshSec = function () {
    const raw = settings().walletRefreshSec;
    if (raw === undefined || raw === null || raw === '') return REFRESH_DEFAULT;
    const v = Number(raw);
    if (!Number.isFinite(v) || v < 0) return REFRESH_DEFAULT;
    return Math.min(3600, Math.round(v));
  };

  let walletTimer = null;

  FP.armWalletTimer = function () {
    const sec = FP.walletRefreshSec();
    if (walletTimer) { clearInterval(walletTimer); walletTimer = null; }
    if (!sec) return 0;
    const force = sec < 120;
    walletTimer = setInterval(() => { if (FP.refreshUsage) FP.refreshUsage({ force }); }, sec * 1000);
    return sec;
  };

  FP.setWalletRefresh = function (sec, opts = {}) {
    const v = Math.max(0, Math.min(3600, Math.round(Number(sec) || 0)));
    S.meta.settings = { ...settings(), walletRefreshSec: v };
    if (opts.persist !== false) {
      try { window.freePi.setSettings({ walletRefreshSec: v }); } catch {}
    }
    const armed = FP.armWalletTimer();
    if (typeof FP.syncThemeDialog === 'function') FP.syncThemeDialog();
    return armed;
  };

  FP.refreshWalletNow = async function () {
    const btn = $('walletRefresh');
    if (btn) { btn.classList.add('busy'); btn.disabled = true; }
    try { if (FP.refreshUsage) await FP.refreshUsage({ force: true }); } catch {}
    if (btn) { btn.classList.remove('busy'); btn.disabled = false; }
  };

  // ---------------------------------------------------------------- khởi động

  let guardianStarted = false;

  FP.initTheme = async function () {
    const s = settings();
    const savedDesign = normalizeDesign({
      ...(s.uiDesign || {}),
      theme: (s.uiDesign && s.uiDesign.theme) || s.theme || 'dark',
      motion: (s.uiDesign && s.uiDesign.motion) || s.uiMotion || 'auto',
      vibrancy: (s.uiDesign && s.uiDesign.vibrancy) || s.uiVibrancy || 'normal'
    });
    designHistory = Array.isArray(s.uiHistory) ? s.uiHistory.slice(0, 8) : [];
    customPresets = Array.isArray(s.uiPresets) ? s.uiPresets.slice(0, 12) : [];

    commitDesignDom(savedDesign);
    FP.applyChatBackground(s.chatBackground, { persist: false });
    FP.armWalletTimer();
    measureDensity();
    measureAiMood();
    syncAdaptiveAttrs();

    if (!guardianStarted) {
      guardianStarted = true;
      window.addEventListener('resize', measureDensity);
      const stEl = $('state');
      if (stEl && typeof MutationObserver !== 'undefined') {
        new MutationObserver(measureAiMood).observe(stEl, { attributes: true, attributeFilter: ['class'] });
      }
      startFpsGuardian();
    }
  };

  // ---------------------------------------------------------------- hộp thoại Giao diện & AI UI Studio

  function setDialogTab(tab) {
    activeDialogTab = tab === 'studio' ? 'studio' : 'general';
    const tabsEl = $('thModalTabs');
    if (tabsEl) {
      for (const b of tabsEl.querySelectorAll('[data-th-tab]')) {
        b.classList.toggle('on', b.dataset.thTab === activeDialogTab);
      }
    }
    const pGen = $('thPaneGeneral');
    const pStu = $('thPaneStudio');
    if (pGen) pGen.hidden = activeDialogTab !== 'general';
    if (pStu) pStu.hidden = activeDialogTab !== 'studio';
  }

  function paintThemes() {
    const box = $('thThemes');
    if (!box) return;
    const CHK = '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';
    box.innerHTML = THEMES.map(t => `
      <button type="button" class="th-theme${t.id === choice ? ' on' : ''}" data-theme="${t.id}" title="${FP.esc(t.name)} — ${FP.esc(t.note)}">
        <span class="th-ck" aria-hidden="true">${t.id === choice ? CHK : ''}</span>
        <div class="th-mock th-mock-${t.id}" aria-hidden="true">
          <div class="tm-bar"><i></i><i></i><i></i></div>
          <div class="tm-body">
            <div class="tm-side"><span></span><span></span><span></span></div>
            <div class="tm-main">
              <div class="tm-bub u"></div>
              <div class="tm-bub a"></div>
              <div class="tm-comp"><i></i></div>
            </div>
          </div>
        </div>
        <div class="th-meta">
          <span class="nm">${FP.esc(t.name)}</span>
          <span class="nt">${FP.esc(t.note)}</span>
        </div>
      </button>`).join('');
  }

  function paintStudioPane() {
    const moodGrid = $('thMoodGrid');
    if (moodGrid) {
      moodGrid.innerHTML = CURATED_PRESETS.map(p => {
        const on = p.patch.theme === choice && p.patch.accent === accentPref && p.patch.radius === radiusPref && p.patch.surface === surfacePref;
        return `<button type="button" class="th-mood-card${on ? ' on' : ''}" data-mood-id="${p.id}">
          <span class="th-mood-sw" style="background:${p.swatch}" aria-hidden="true"></span>
          <span class="th-mood-info"><b>${FP.esc(p.name)}</b><small>${FP.esc(p.desc)}</small></span>
        </button>`;
      }).join('');
    }

    const accRow = $('thAccentRow');
    if (accRow) {
      accRow.innerHTML = ACCENTS.map(a => `
        <button type="button" class="th-acc-pill${a.id === accentPref ? ' on' : ''}" data-accent="${a.id}" title="Bảng màu ${FP.esc(a.name)}">
          <span class="th-acc-dot" style="background:${a.swatch}"></span>
          <span>${FP.esc(a.name)}</span>
        </button>`).join('');
    }

    const syncSeg = (id, attr, val) => {
      const el = $(id);
      if (!el) return;
      for (const b of el.querySelectorAll(`[data-${attr}]`)) b.classList.toggle('on', b.dataset[attr] === val);
    };
    syncSeg('thRadiusSeg', 'radius', radiusPref);
    syncSeg('thSurfaceSeg', 'surface', surfacePref);
    syncSeg('thScaleSeg', 'scale', scalePref);

    const savedBox = $('thSavedPresets');
    if (savedBox) {
      if (!customPresets.length) {
        savedBox.innerHTML = '<div class="th-empty-mini">Chưa có mẫu riêng — thử biến đổi rồi bấm <b>Lưu mẫu</b> để dùng lại 1 chạm.</div>';
      } else {
        savedBox.innerHTML = customPresets.map(p => `
          <div class="th-saved-row">
            <button type="button" class="th-saved-apply" data-preset-apply="${FP.esc(p.id)}">
              <b>${FP.esc(p.name)}</b>
              <small>${FP.esc(describeDesignShort(p.patch))}</small>
            </button>
            <button type="button" class="th-saved-del" data-preset-del="${FP.esc(p.id)}" title="Xoá mẫu">×</button>
          </div>`).join('');
      }
    }

    const histBox = $('thHistoryList');
    const undoBtn = $('thUndoBtn');
    if (undoBtn) undoBtn.disabled = !previewSession && !designHistory.length;
    if (histBox) {
      if (!designHistory.length) {
        histBox.innerHTML = '<div class="th-empty-mini">Mỗi lần bạn biến đổi &amp; áp dụng sẽ tự lưu mốc an toàn tại đây để hoàn tác bất cứ lúc nào.</div>';
      } else {
        histBox.innerHTML = designHistory.slice(0, 4).map((h, i) => `
          <button type="button" class="th-hist-row" data-hist-idx="${i}">
            <span class="th-hist-dot"></span>
            <span class="th-hist-lb">${FP.esc(h.label)}</span>
            <span class="th-hist-act">Khôi phục</span>
          </button>`).join('');
      }
    }
  }

  function syncRangeTrack(inp) {
    if (!inp) return;
    const min = Number(inp.min) || 0;
    const max = Number(inp.max) || 100;
    const val = Number(inp.value) || 0;
    const pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
    inp.style.setProperty('--pct', `${pct}%`);
  }

  FP.syncThemeDialog = function () {
    const dlg = $('themeDlg');
    if (!dlg || dlg.hidden) return;
    paintThemes();
    paintStudioPane();
    syncAdaptiveBadge();
    renderPreviewBar();

    const motSeg = $('thMotionSeg');
    if (motSeg) {
      for (const b of motSeg.querySelectorAll('[data-motion]')) b.classList.toggle('on', b.dataset.motion === motionPref);
    }
    const vibSeg = $('thVibrancySeg');
    if (vibSeg) {
      for (const b of vibSeg.querySelectorAll('[data-vibrancy]')) b.classList.toggle('on', b.dataset.vibrancy === vibrancyPref);
    }
    const morphChk = $('thAutoMorphToggle');
    if (morphChk) morphChk.checked = !!autoMorphPref;

    const bg = FP.chatBackground();
    const hasImg = bg.mode === 'image' && !!bg.url;
    const nameEl = $('thBgName');
    if (nameEl) nameEl.textContent = hasImg ? (bg.name || 'Hình nền đang áp dụng') : 'Chưa đặt hình nền';
    const prevEl = $('thBgPreview');
    if (prevEl) {
      prevEl.classList.toggle('has-img', hasImg);
      if (hasImg) {
        const blur = Math.max(0, Math.min(24, Number(bg.blur) || 0));
        const dim = Math.max(0, Math.min(90, Number(bg.dim) || 0));
        prevEl.style.setProperty('--prev-img', `url("${bg.url}")`);
        prevEl.style.setProperty('--prev-blur', `${Math.round(blur / 3)}px`);
        prevEl.style.setProperty('--prev-dim', String(dim / 100));
      } else {
        prevEl.style.removeProperty('--prev-img');
      }
    }
    const clearBtn = $('thBgClear');
    if (clearBtn) clearBtn.disabled = !hasImg;

    const fit = bg.fit || 'cover';
    if ($('thBgFit')) $('thBgFit').value = fit;
    const fitSeg = $('thBgFitSeg');
    if (fitSeg) {
      for (const b of fitSeg.querySelectorAll('[data-fit]')) b.classList.toggle('on', b.dataset.fit === fit);
    }

    const blurInp = $('thBgBlur');
    if (blurInp) { blurInp.value = String(Number(bg.blur) || 0); syncRangeTrack(blurInp); }
    if ($('thBgBlurVal')) $('thBgBlurVal').textContent = `${Number(bg.blur) || 0}px`;

    const dimInp = $('thBgDim');
    if (dimInp) { dimInp.value = String(Number(bg.dim) || 0); syncRangeTrack(dimInp); }
    if ($('thBgDimVal')) $('thBgDimVal').textContent = `${Number(bg.dim) || 0}%`;

    const sec = FP.walletRefreshSec();
    if ($('thRefresh')) $('thRefresh').value = String(sec);
    const quick = document.querySelector('.th-quick');
    if (quick) {
      for (const b of quick.querySelectorAll('[data-sec]')) b.classList.toggle('on', Number(b.dataset.sec) === sec);
    }
  };

  FP.openTheme = function (tab) {
    const dlg = $('themeDlg');
    if (!dlg) return;
    if (tab) setDialogTab(tab);
    else setDialogTab(activeDialogTab);
    dlg.hidden = false;
    FP.syncThemeDialog();
    if (activeDialogTab === 'studio' && $('thAiPrompt')) {
      setTimeout(() => $('thAiPrompt').focus(), 40);
    }
  };

  FP.closeTheme = function () {
    const dlg = $('themeDlg');
    if (dlg) dlg.hidden = true;
  };

  // ---------------------------------------------------------------- gắn sự kiện

  if ($('themeClose')) $('themeClose').addEventListener('click', () => FP.closeTheme());
  if ($('themeDlg')) $('themeDlg').addEventListener('click', e => { if (e.target === $('themeDlg')) FP.closeTheme(); });

  if ($('thModalTabs')) $('thModalTabs').addEventListener('click', e => {
    const btn = e.target.closest('[data-th-tab]');
    if (!btn) return;
    setDialogTab(btn.dataset.thTab);
    FP.syncThemeDialog();
  });

  if ($('thThemes')) $('thThemes').addEventListener('click', e => {
    const btn = e.target.closest('[data-theme]');
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    FP.applyTheme(btn.dataset.theme, {
      persist: true,
      origin: { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
    });
  });

  if ($('thMotionSeg')) $('thMotionSeg').addEventListener('click', e => {
    const btn = e.target.closest('[data-motion]');
    if (!btn) return;
    FP.setUiMotion(btn.dataset.motion, { persist: true });
    FP.toast(`Hiệu ứng chuyển động: ${btn.textContent.trim()}`);
  });

  if ($('thVibrancySeg')) $('thVibrancySeg').addEventListener('click', e => {
    const btn = e.target.closest('[data-vibrancy]');
    if (!btn) return;
    FP.setUiVibrancy(btn.dataset.vibrancy, { persist: true });
    FP.toast(`Sắc độ giao diện: ${btn.textContent.trim()}`);
  });

  if ($('thAutoMorphToggle')) $('thAutoMorphToggle').addEventListener('change', e => {
    FP.setAutoMorph(!!e.target.checked, { persist: true });
    FP.toast(e.target.checked ? 'Đã bật Tự biến hình Workspace theo ngữ cảnh' : 'Đã chuyển bố cục sang cố định thủ công');
  });

  if ($('thHealBtn')) $('thHealBtn').addEventListener('click', () => FP.healLayout());

  // --- AI UI Studio Controls
  function submitStudioPrompt(inpEl, originBtn) {
    const txt = inpEl ? inpEl.value.trim() : '';
    if (!txt) {
      FP.toast('Nhập mô tả giao diện bạn muốn — hoặc bấm "AI Đề xuất"', { tone: 'info' });
      if (inpEl) inpEl.focus();
      return;
    }
    const rect = originBtn ? originBtn.getBoundingClientRect() : null;
    const origin = rect ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } : null;
    FP.runUiCommand(txt, { apply: false, origin, minimizeDialog: true });
  }

  if ($('thAiRun')) $('thAiRun').addEventListener('click', () => submitStudioPrompt($('thAiPrompt'), $('thAiRun')));
  if ($('thAiPrompt')) $('thAiPrompt').addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); submitStudioPrompt($('thAiPrompt'), $('thAiRun')); }
  });
  if ($('thAiSuggest')) $('thAiSuggest').addEventListener('click', e => {
    const r = e.currentTarget.getBoundingClientRect();
    FP.suggestSmartUi({ origin: { x: r.left + r.width / 2, y: r.top + r.height / 2 }, minimizeDialog: true });
  });
  if ($('thQuickStudioRun')) $('thQuickStudioRun').addEventListener('click', () => submitStudioPrompt($('thQuickStudioInput'), $('thQuickStudioRun')));
  if ($('thQuickStudioInput')) $('thQuickStudioInput').addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); submitStudioPrompt($('thQuickStudioInput'), $('thQuickStudioRun')); }
  });
  if ($('thQuickSuggest')) $('thQuickSuggest').addEventListener('click', e => {
    const r = e.currentTarget.getBoundingClientRect();
    FP.suggestSmartUi({ origin: { x: r.left + r.width / 2, y: r.top + r.height / 2 }, minimizeDialog: true });
  });

  if ($('thMoodGrid')) $('thMoodGrid').addEventListener('click', e => {
    const btn = e.target.closest('[data-mood-id]');
    if (!btn) return;
    const preset = CURATED_PRESETS.find(p => p.id === btn.dataset.moodId);
    if (!preset) return;
    const r = btn.getBoundingClientRect();
    FP.previewUiDesign(preset.patch, {
      origin: { x: r.left + r.width / 2, y: r.top + r.height / 2 },
      label: `Xem trước: ${preset.name}`,
      minimizeDialog: false
    });
  });

  if ($('thAccentRow')) $('thAccentRow').addEventListener('click', e => {
    const btn = e.target.closest('[data-accent]');
    if (!btn) return;
    const r = btn.getBoundingClientRect();
    FP.previewUiDesign({ accent: btn.dataset.accent }, {
      origin: { x: r.left + r.width / 2, y: r.top + r.height / 2 },
      label: `Bảng màu: ${(ACCENTS.find(a => a.id === btn.dataset.accent) || {}).name || btn.dataset.accent}`
    });
  });

  if ($('thRadiusSeg')) $('thRadiusSeg').addEventListener('click', e => {
    const btn = e.target.closest('[data-radius]');
    if (!btn) return;
    FP.previewUiDesign({ radius: btn.dataset.radius }, { label: `Bo góc: ${btn.textContent.trim()}`, animate: false });
  });
  if ($('thSurfaceSeg')) $('thSurfaceSeg').addEventListener('click', e => {
    const btn = e.target.closest('[data-surface]');
    if (!btn) return;
    FP.previewUiDesign({ surface: btn.dataset.surface }, { label: `Chất liệu: ${btn.textContent.trim()}`, animate: false });
  });
  if ($('thScaleSeg')) $('thScaleSeg').addEventListener('click', e => {
    const btn = e.target.closest('[data-scale]');
    if (!btn) return;
    FP.previewUiDesign({ scale: btn.dataset.scale }, { label: `Cỡ chữ: ${btn.textContent.trim()}`, animate: false });
  });

  if ($('thSavedPresets')) $('thSavedPresets').addEventListener('click', e => {
    const del = e.target.closest('[data-preset-del]');
    if (del) {
      customPresets = customPresets.filter(p => p.id !== del.dataset.presetDel);
      persistDesign(currentDesign());
      paintStudioPane();
      FP.toast('Đã xoá mẫu giao diện');
      return;
    }
    const app = e.target.closest('[data-preset-apply]');
    if (app) {
      const p = customPresets.find(x => x.id === app.dataset.presetApply);
      if (!p) return;
      const r = app.getBoundingClientRect();
      FP.previewUiDesign(p.patch, { origin: { x: r.left + r.width / 2, y: r.top + r.height / 2 }, label: `Mẫu: ${p.name}` });
    }
  });

  if ($('thHistoryList')) $('thHistoryList').addEventListener('click', e => {
    const row = e.target.closest('[data-hist-idx]');
    if (!row) return;
    const item = designHistory[Number(row.dataset.histIdx)];
    if (!item) return;
    const r = row.getBoundingClientRect();
    FP.applyUiDesign(item.design, { origin: { x: r.left + r.width / 2, y: r.top + r.height / 2 }, label: item.label });
  });

  if ($('thUndoBtn')) $('thUndoBtn').addEventListener('click', e => {
    const r = e.currentTarget.getBoundingClientRect();
    FP.rollbackUiDesign({ origin: { x: r.left + r.width / 2, y: r.top + r.height / 2 } });
  });
  if ($('thResetDesignBtn')) $('thResetDesignBtn').addEventListener('click', e => {
    const r = e.currentTarget.getBoundingClientRect();
    FP.resetUiDesign({ origin: { x: r.left + r.width / 2, y: r.top + r.height / 2 } });
  });
  if ($('thSavePresetBtn')) $('thSavePresetBtn').addEventListener('click', () => FP.saveCurrentPreset());

  // --- Floating Live Preview Bar
  if ($('uiPrevApply')) $('uiPrevApply').addEventListener('click', () => FP.applyUiDesign(null, { persist: true, animate: false }));
  if ($('uiPrevUndo')) $('uiPrevUndo').addEventListener('click', e => {
    const r = e.currentTarget.getBoundingClientRect();
    FP.rollbackUiDesign({ origin: { x: r.left + r.width / 2, y: r.top + r.height / 2 } });
  });
  if ($('uiPrevSave')) $('uiPrevSave').addEventListener('click', () => FP.saveCurrentPreset());
  if ($('uiPrevOpenStudio')) $('uiPrevOpenStudio').addEventListener('click', () => FP.openTheme('studio'));

  // --- Hình nền & Số dư
  if ($('thBgPick')) $('thBgPick').addEventListener('click', () => FP.chooseChatBackground());
  if ($('thBgClear')) $('thBgClear').addEventListener('click', () => FP.clearChatBackground());

  if ($('thBgFit')) $('thBgFit').addEventListener('change', e => {
    FP.applyChatBackground({ ...FP.chatBackground(), fit: e.target.value }, { persist: true });
  });
  if ($('thBgFitSeg')) $('thBgFitSeg').addEventListener('click', e => {
    const btn = e.target.closest('[data-fit]');
    if (!btn) return;
    FP.applyChatBackground({ ...FP.chatBackground(), fit: btn.dataset.fit }, { persist: true });
  });

  const liveBg = patch => FP.applyChatBackground({ ...FP.chatBackground(), ...patch }, { persist: true });
  if ($('thBgBlur')) $('thBgBlur').addEventListener('input', e => liveBg({ blur: Number(e.target.value) }));
  if ($('thBgDim')) $('thBgDim').addEventListener('input', e => liveBg({ dim: Number(e.target.value) }));

  if ($('thRefresh')) $('thRefresh').addEventListener('change', e => {
    FP.setWalletRefresh(e.target.value);
    FP.toast(FP.walletRefreshSec() ? `Số dư: cập nhật mỗi ${FP.walletRefreshSec()} giây` : 'Số dư: đã tắt cập nhật tự động');
  });

  const quick = document.querySelector('.th-quick');
  if (quick) quick.addEventListener('click', e => {
    const btn = e.target.closest('[data-sec]');
    if (!btn) return;
    FP.setWalletRefresh(Number(btn.dataset.sec));
    FP.toast(FP.walletRefreshSec() ? `Số dư: cập nhật mỗi ${FP.walletRefreshSec()} giây` : 'Số dư: đã tắt cập nhật tự động');
  });

  if ($('thRefreshNow')) $('thRefreshNow').addEventListener('click', () => FP.refreshWalletNow());
  if ($('walletRefresh')) $('walletRefresh').addEventListener('click', e => { e.preventDefault(); FP.refreshWalletNow(); });
})(window.FP);
