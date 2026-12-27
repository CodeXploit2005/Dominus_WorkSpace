// Renderer — tab "Multi-agent": cấu hình agent, giao nhiệm vụ, xem task board,
// dòng sự kiện, báo cáo từng agent và kết luận cuối.
//
// Toàn bộ text do model sinh ra được escape (FP.esc) hoặc qua FP.md (đã escape bên
// trong) — không bao giờ nhét thẳng vào innerHTML.
//
// Mọi thao tác đi qua window.freePi.ma* (preload) → IPC có kiểm tra ở main.
window.FP = window.FP || {};

(function (FP) {
  const S = FP.S;
  const $ = id => document.getElementById(id);
  const bind = (id, fn) => { const el = $(id); if (el) el.addEventListener('click', fn); };

  const ma = {
    states: new Map(),      // tabId -> state (ma:get)
    goals: new Map(),       // tabId -> nhiệm vụ đang soạn (mỗi tab một ô riêng)
    catalog: null,          // { models:[{provider,id,access,usage}], total }
    catalogErr: '',
    draft: null,            // cấu hình đang sửa trong hộp thoại
    prog: new Map(),        // taskId -> {elapsedSec, idleSec, extendedCount, ts} (đồng hồ task)
    stream: new Map(),      // tabId -> 'plan' | 'decision' | 'final' (Leader stream đang xem)
    filter: new Map(),      // tabId -> 'important' | 'all' (lọc dòng sự kiện)
    live: new Map(),        // tabId -> [{agentId, taskId, elapsedSec, idleSec, extendedCount, ts, done}]
    tick: 0,                // id interval cập nhật đồng hồ task đang chạy
    sig: '',                // chữ ký để khỏi vẽ lại vô ích
    refreshing: new Map()
  };
  FP.MA = ma;

  const ROLE_LABEL = { leader: 'Leader', worker: 'Worker', tester: 'Tester' };
  // Biểu tượng đứng đầu mỗi chip agent (cạnh mã MA-x) — nhìn nhanh ra vai trò.
  const ROLE_ICON = { leader: '👑', worker: '🛠', tester: '🧪' };
  const RUN_LABEL = {
    idle: 'chưa chạy', planning: 'đang lập kế hoạch', running: 'đang chạy',
    finished: 'hoàn tất', stopped: 'đã dừng', failed: 'lỗi'
  };
  const TASK_LABEL = {
    queued: 'chờ', running: 'đang làm', waiting: 'chờ Leader', completed: 'hoàn tất',
    failed: 'thất bại', cancelled: 'đã huỷ'
  };
  const EV_LABEL = {
    run_start: 'khởi tạo phiên', plan: 'Leader lập kế hoạch', task_queued: 'xếp hàng công việc',
    task_start: 'giao việc', task_report: 'báo cáo Worker', agent_error: 'lỗi agent',
    agent_turn: 'hoàn tất lượt gọi', ma_compacted: 'nén ngữ cảnh', agent_busy_queued: 'chờ đến lượt',
    report_batched: 'gộp báo cáo', report_id_mismatch: 'đối chiếu mã báo cáo',
    idle_warning: 'sắp chạm hạn chờ', extend: 'gia hạn thời gian',
    max_task_hit: 'chạm trần thời gian task', idle_timeout_hit: 'quá hạn chờ phản hồi',
    model_verify: 'xác thực model', ui_blocked: 'giao diện đang bận',
    prompt_retry: 'thử gửi lại', session_repin: 'đồng bộ lại phiên',
    task_progress: 'vẫn đang làm (gia hạn)', rescue: 'nhắc agent trả báo cáo',
    test_start: 'giao Tester kiểm tra', verdict: 'Tester kết luận', decision: 'Leader quyết định',
    retry: 'yêu cầu làm lại', limit_hit: 'chạm giới hạn', agent_boot: 'khởi động agent',
    agent_exit: 'agent thoát', leader_switch: 'chuyển sang Leader phụ',
    leader_switch_back: 'quay lại Leader chính', run_end: 'kết thúc run', cancelled: 'đã huỷ run'
  };
  const END_LABEL = {
    finish: 'Leader kết luận hoàn tất', cancelled: 'người dùng dừng', limit_time: 'hết thời gian cho phép',
    limit_time_done: 'đạt mục tiêu — dừng vì hết thời gian chờ task còn lại',
    limit_rounds: 'hết số vòng điều phối', tester_error: 'Tester chưa xác minh được kết quả', no_progress: 'không còn việc nào chạy được',
    finish_pending: 'Leader kết luận khi còn task chưa xong',
    plan_invalid: 'Leader không tạo được kế hoạch hợp lệ', decision_invalid: 'Leader không ra được quyết định hợp lệ',
    stream_broken: 'Kết nối bị ngắt khi Leader lập kế hoạch', idle_timeout: 'Hết thời gian chờ dữ liệu từ model',
    network: 'Không kết nối được với model khi lập kế hoạch',
    leader_failover_limit: 'chuyển Leader quá số lần cho phép',
    config_invalid: 'cấu hình không hợp lệ', no_goal: 'chưa có nhiệm vụ', error: 'lỗi không mong đợi'
  };

  // mm:ss / h:mm:ss cho đồng hồ còn lại.
  const fmtDur = sec => {
    const s = Math.max(0, Math.round(Number(sec) || 0));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
  };

  const activeMa = () => {
    const t = FP.activeTab();
    return t && t.kind === 'multiagent' ? t : null;
  };
  const stateOf = id => ma.states.get(id) || null;

  FP.maStateOf = stateOf;
  FP.maRunning = id => {
    const st = stateOf(id);
    return !!(st && st.run && (st.run.status === 'running' || st.run.status === 'planning'));
  };
  FP.maDot = tab => {
    if (FP.maRunning(tab.id)) return 'dot work';
    const st = stateOf(tab.id);
    if (tab.error || (st && st.run && st.run.status === 'failed')) return 'dot err';
    if (st && st.run && st.run.status === 'stopped') return 'dot';
    return 'dot ok';
  };

  // ------------------------------------------------------------ panel / chuyển tab

  // Được gọi từ renderChat + updateToolbar (ui-core/ui-tabs) mỗi lần đổi tab.
  FP.maApplyPanel = function () {
    const panel = $('maPanel');
    if (!panel) return;
    const t = activeMa();
    panel.hidden = !t;
    document.body.classList.toggle('is-ma-mode', !!t);

    const chat = $('chat');
    const boot = $('boot');
    const composer = document.querySelector('.composer');
    const morphBar = $('morphStrip');
    const maQuick = $('maToolbarQuick');
    const classicOnly = ['modelChip', 'thinkChip', 'keyMode', 'jailbreak', 'showTerm', 'showGraph', 'restart', 'state', 'morphPill', 'morphSep'];

    if (!t) {
      if (composer) composer.hidden = false;
      if (maQuick) maQuick.hidden = true;
      for (const k of classicOnly) { const el = $(k); if (el) el.hidden = false; }
      const tbGroup = document.querySelector('.toolbar .tb-group');
      if (tbGroup) tbGroup.hidden = false;
      if (FP.renderThinkChip) FP.renderThinkChip();
      if (FP.renderKeyState) FP.renderKeyState();
      if (window.__FP_MA_SYNC__) window.__FP_MA_SYNC__();
      return;
    }

    if (chat) chat.hidden = true;
    if (boot) boot.hidden = true;
    if (composer) composer.hidden = true;
    if (morphBar) morphBar.hidden = true;
    if (maQuick) maQuick.hidden = false;
    const tbGroup = document.querySelector('.toolbar .tb-group');
    if (tbGroup) tbGroup.hidden = true;
    // Chỉ ẩn panel terminal nếu panel đó KHÔNG phải panel agent của tab MA.
    const tb = $('maTermBar');
    if ($('termPanel') && (!tb || tb.hidden)) $('termPanel').hidden = true;
    for (const k of classicOnly) { const el = $(k); if (el) el.hidden = true; }

    if (!stateOf(t.id)) {
      if (window.__FP_MA_SYNC__) window.__FP_MA_SYNC__();
      FP.maLoad(t.id);
      return;
    }
    const sig = panelSig(t.id);
    if (sig !== ma.sig) { ma.sig = sig; FP.maRender(); }
    else if (window.__FP_MA_SYNC__) window.__FP_MA_SYNC__();
  };

  function panelSig(id) {
    const st = stateOf(id);
    if (!st) return 'none';
    const r = st.run;
    return [
      id,
      st.valid ? 'v' : 'i' + (st.errors || []).length,
      (st.config.agents || []).length,
      r ? `${r.runId}:${r.status}:${r.round}:${(r.events || []).length}` : 'norun',
      r ? (r.tasks || []).map(t => t.id + t.status + (t.verdict ? t.verdict.verdict : '')).join('|') : '',
      st.tab.error || ''
    ].join('/');
  }

  FP.maSwitchTo = async function (id) {
    const r = await window.freePi.maFocus(id);
    S.activeId = id;
    if (r && r.ok && r.state) ma.states.set(id, r.state);
    FP.renderTabs();
    FP.updateToolbar();
    // Panel terminal đang mở: phải chuyển sang xem agent của tab MA này.
    if (!$('termPanel').hidden && FP.maTermOpen) { FP.maRender(); await FP.maTermOpen(id); return; }
    FP.maRender();
  };

  FP.maNewTab = async function (opts = {}) {
    const folder = (FP.activeTab() || {}).folder || S.meta.folder;
    const r = await window.freePi.maCreate({ folder });
    if (!r || !r.ok) { FP.toast((r && r.error) || 'không tạo được tab Multi-agent'); return; }
    ma.states.set(r.state.tab.id, r.state);
    S.activeId = r.state.tab.id;
    FP.renderTabs();
    FP.updateToolbar();
    FP.maRender();
    if (opts && opts.openConfig) FP.openMaConfig();
  };

  FP.maLoad = async function (id) {
    const r = await window.freePi.maGet(id);
    if (r && r.ok && r.state) {
      ma.states.set(id, r.state);
      ma.sig = '';
      if (S.activeId === id) { FP.maRender(); FP.renderTabs(); }
    }
  };

  // Đồng bộ task/verdict từ main sau khi có event (gộp nhiều event vào một lần đọc).
  function scheduleRefresh(id) {
    if (ma.refreshing.get(id)) return;
    ma.refreshing.set(id, true);
    setTimeout(() => {
      ma.refreshing.delete(id);
      FP.maLoad(id);
    }, 400);
  }

  // ------------------------------------------------------------ vẽ panel

  FP.maRender = function () {
    const t = activeMa();
    if (!t) return;
    const st = stateOf(t.id);
    if (!st) return;

    const run = st.run;
    const running = !!(run && (run.status === 'running' || run.status === 'planning'));

    const remain = run && typeof run.remainingSec === 'number' ? run.remainingSec : null;
    ma.remain = remain === null ? null : { sec: remain, ts: Date.now() };
    $('maSub').innerHTML = run
      ? `${FP.esc(RUN_LABEL[run.status] || run.status)} · vòng ${FP.esc(String(run.round || 0))}/${FP.esc(String((run.limits && run.limits.maxRounds) || '?'))}` +
        (remain === null ? '' : ` · còn <span id="maRemain" class="ma-clock">${FP.esc(fmtDur(remain))}</span>`)
      : FP.esc(st.valid ? 'chưa chạy' : 'cấu hình chưa hợp lệ');
    $('maRunBtn').hidden = running;
    $('maStopBtn').hidden = !running;
    $('maCfgBtn').disabled = running;
    // T3: run xong thì ô nhiệm vụ vẫn sửa được (readOnly chỉ khi ĐANG chạy) để nhập tiếp.
    $('maGoal').readOnly = running;
    $('maGoal').disabled = false;
    // Nhiệm vụ đang soạn thuộc về từng tab (đổi tab không lẫn chữ của tab khác).
    if (document.activeElement !== $('maGoal')) {
      const want = ma.goals.get(t.id) || '';
      if ($('maGoal').value !== want) $('maGoal').value = want;
    }

    renderBanner(st);
    renderAgents(st);
    renderStream(st);
    applyMaLayout(st);
    renderTasks(st);
    renderTimeline(st);
    renderFinal(st);
    if (window.__FP_MA_SYNC__) window.__FP_MA_SYNC__();
  };

  function renderBanner(st) {
    const el = $('maBanner');
    const bits = [];
    if (!st.valid) {
      const errs = (st.errors || []).map(e => e.message).slice(0, 4);
      bits.push(`<div class="ma-ban bad">Cấu hình chưa hợp lệ: ${FP.esc(errs.join(' · '))} — bấm ⚙ Cấu hình.</div>`);
    }
    if (st.tab.error) bits.push(`<div class="ma-ban bad">${FP.esc(st.tab.error)}</div>`);
    if (st.run && st.run.status === 'finished') {
      // T3: run xong KHÔNG đóng phiên — nói rõ để người dùng nhập nhiệm vụ tiếp.
      const kept = (st.sessions || []).filter(s => s.alive).length;
      bits.push(`<div class="ma-ban ok">Run hoàn tất. ${FP.esc(END_LABEL[st.run.endReason] || st.run.endReason || '')}` +
        (kept ? ` · giữ ${kept} phiên agent — nhập nhiệm vụ mới để làm tiếp, không mất ngữ cảnh.` : '.') +
        '</div>');
    }
    else if (st.run && (st.run.status === 'stopped' || st.run.status === 'failed')) {
      // D4: thêm dòng phụ "dừng ở đâu, bao lâu, lý do kỹ thuật" + link event log.
      const why = END_LABEL[st.run.endReason] || st.run.endReason || 'không rõ';
      bits.push(`<div class="ma-ban bad">Dừng: ${FP.esc(why)}${st.run.error ? ' — ' + FP.esc(st.run.error) : ''}</div>`);
      bits.push(`<div class="ma-ban bad sub" data-log="${FP.esc(st.run.logFile || '')}" title="bấm để mở thư mục nhật ký run">${FP.esc(stopDetail(st.run))}</div>`);
    } else if (!st.run && st.lastRun) {
      bits.push(`<div class="ma-ban">Run trước: ${FP.esc(RUN_LABEL[st.lastRun.status] || st.lastRun.status || '')} · ${FP.esc(END_LABEL[st.lastRun.endReason] || st.lastRun.endReason || '')} — bấm ▶ Chạy để chạy lại thủ công.</div>`);
    }
    if (st.mode === 'fake') bits.push(`<div class="ma-ban warn">Đang ở chế độ agent GIẢ (MA_MOCK=1): không gọi model thật, không tốn token.</div>`);
    el.innerHTML = bits.join('');
    el.hidden = !bits.length;
  }

  // "Dừng ở task T? sau Ns — <mã lỗi>" + đường dẫn event log (bấm để mở thư mục).
  function stopDetail(run) {
    const tasks = run.tasks || [];
    const bad = tasks.find(t => t.testerError) || [...tasks].reverse().find(t =>
      ['running', 'failed', 'cancelled', 'waiting'].includes(t.status));
    const secs = run.startedAt ? Math.round(((run.endedAt || Date.now()) - run.startedAt) / 1000) : 0;
    const evs = run.events || [];
    const lastErr = [...evs].reverse().find(e => e.type === 'agent_error' || e.type === 'task_report' || e.type === 'limit_hit');
    const bits = [];
    bits.push(bad ? `dừng ở task ${bad.id}` : tasks.some(t => t.attempts || t.status === 'completed') || evs.some(e => e.type === 'task_start')
      ? 'đã chạy task' : 'dừng trước khi có task chạy');
    bits.push(`sau ${secs}s`);
    if (bad?.testerError) bits.push('Tester — ' + bad.testerError.slice(0, 200));
    else if (lastErr) bits.push(`lý do kỹ thuật: ${lastErr.code ? '[' + lastErr.code + '] ' : ''}${String(lastErr.error || lastErr.reason || '').slice(0, 220)}`);
    const txt = bits.join(' · ');
    return run.logFile ? `${txt} — event log: ${run.logFile}` : txt;
  }

  // D4: bấm dòng phụ để mở thư mục chứa event log của run.
  {
    const bn = $('maBanner');
    if (bn) bn.addEventListener('click', e => {
      const el = e.target.closest('.ma-ban.sub');
      const p = el && el.dataset.log;
      if (p && window.freePi.showInFolder) window.freePi.showInFolder(p);
    });
  }

  function agentBusy(st, agentId) {
    const tasks = (st.run && st.run.tasks) || [];
    const hit = tasks.find(t => t.status === 'running' && t.agentId === agentId);
    return hit ? hit.id : '';
  }

  function renderAgents(st) {
    const el = $('maAgents');
    const agents = (st.config && st.config.agents) || [];
    if (!agents.length) { el.innerHTML = '<div class="empty">Chưa có agent — bấm ⚙ Cấu hình.</div>'; return; }
    const lead = (st.run && st.run.leader) || null;
    el.innerHTML = agents.map((a, i) => {
      const busy = agentBusy(st, a.id);
      const stt = busy ? `đang làm ${FP.esc(busy)}` : (FP.maRunning(st.tab.id) ? 'chờ' : '—');
      // Phần B: chip "chính"/"phụ" + đánh dấu Leader đang phụ trách.
      let chip = '';
      if (a.role === 'leader') {
        if (a.backup) chip = '<span class="ma-chip phu">phụ</span>';
        else if (a.primary || agents.filter(x => x.role === 'leader').length === 1) chip = '<span class="ma-chip chinh">chính</span>';
      }
      const active = a.role === 'leader' && lead && ((lead.onBackup && a.backup) || (!lead.onBackup && !a.backup));
      // Mỗi chip là MỘT dòng: icon · mã MA-x · role · tên · model · thinking · trạng thái
      // (style.css đặt white-space: nowrap cho chip và các con của nó).
      return `<div class="ma-agent r-${FP.esc(a.role)}${active ? ' la-active' : ''}">
        <span class="ma-ico" aria-hidden="true">${ROLE_ICON[a.role] || '◆'}</span>
        <span class="ma-code" title="Mã agent trong tab này">MA-${i + 1}</span>
        <span class="ma-role">${FP.esc(ROLE_LABEL[a.role] || a.role)}${chip}</span>
        <span class="ma-aname">${FP.esc(a.name || a.id)}</span>
        <span class="ma-model" title="${FP.esc(a.model || '')}">${FP.esc(a.model || 'chưa chọn model')}</span>
        <span class="ma-think">${FP.esc(a.thinking || '')}</span>
        <span class="ma-ast ${busy ? 'busy' : ''}">${active && FP.maRunning(st.tab.id) ? 'đang phụ trách' : stt}</span>
      </div>`;
    }).join('');
  }

  function renderTasks(st) {
    const el = $('maTasks');
    const tasks = (st.run && st.run.tasks) || [];
    if (!tasks.length) { el.innerHTML = '<div class="empty">Chưa có task — bấm ▶ Chạy.</div>'; return; }
    el.innerHTML = tasks.map(t => {
      const verdict = t.verdict ? `<div class="ma-verdict v-${FP.esc(t.verdict.verdict)}">${FP.esc(t.verdict.verdict)}${t.verdict.summary ? ' · ' + FP.esc(t.verdict.summary.slice(0, 160)) : ''}</div>` : '';
      const report = t.report
        ? `<details class="ma-rep"><summary>Báo cáo worker</summary>
             <div class="ma-rep-sum">${FP.md(t.report.summary || '')}</div>
             ${listBlock('Đã xem', t.report.files_or_areas_examined)}
             ${listBlock('Đã sửa', t.report.changes_made)}
             ${listBlock('Phát hiện', t.report.findings)}
             ${listBlock('Bằng chứng', t.report.evidence)}
             ${listBlock('Vướng mắc', t.report.blockers)}
           </details>`
        : '';
      const warns = (t.warnings || []).length
        ? `<div class="ma-warnbox">⚠ ${t.warnings.map(w => FP.esc(w)).join('<br>⚠ ')}</div>` : '';
      const err = t.error ? `<div class="ma-warnbox">${FP.esc(t.error)}</div>` : '';
      // Phần A4: phần trả lời dở khi phải dừng — để người dùng biết agent làm tới đâu.
      const partial = t.partial
        ? `<details class="ma-rep"><summary>Phần làm dở (partial)</summary><pre class="ma-partial">${FP.esc(t.partial)}</pre></details>` : '';
      // A4: đồng hồ cho task đang chạy (cập nhật mỗi giây, không vẽ lại cả board).
      const clock = t.status === 'running' && t.startedAt
        ? `<span class="ma-clock" data-tid="${FP.esc(t.id)}" data-start="${Number(t.startedAt) || 0}">0s</span>` : '';
      return `<div class="ma-task st-${FP.esc(t.status)}" data-task="${FP.esc(t.id)}">
        <div class="ma-task-h">
          <b>${FP.esc(t.id)}</b>
          <span class="ma-tt">${FP.esc(t.title)}</span>
          <span class="ma-st st-${FP.esc(t.status)}">${FP.esc(TASK_LABEL[t.status] || t.status)}</span>
        </div>
        <div class="ma-task-meta">
          ${t.deps && t.deps.length ? `phụ thuộc: ${FP.esc(t.deps.join(', '))} · ` : ''}
          ${t.attempts ? `${t.attempts} lượt` : 'chưa chạy'}${clock ? ' · ' + clock : ''}
        </div>
        ${verdict}${warns}${err}${partial}${report}
      </div>`;
    }).join('');
    tickClocks();
  }

  // Cập nhật đồng hồ task đang chạy + dòng "đang làm" trong timeline (mm:ss).
  // Chỉ tính trong renderer từ state, không qua IPC.
  function tickClocks() {
    const nodes = document.querySelectorAll('#maTasks .ma-clock');
    nodes.forEach(n => {
      const start = Number(n.dataset.start) || 0;
      const sec = start ? Math.max(0, Math.floor((Date.now() - start) / 1000)) : 0;
      const p = ma.prog.get(n.dataset.tid);
      const idle = p && p.idleSec ? ` · im ${p.idleSec}s` : '';
      const ext = p && p.extendedCount ? ` · gia hạn ${p.extendedCount}` : '';
      n.textContent = `${sec}s${idle}${ext}`;
    });
    document.querySelectorAll('#maTimeline .ev-live .ma-live-clock').forEach(n => {
      const row = n.closest('.ev-live');
      const base = Number(row && row.dataset.base) || 0;
      const ts = Number(row && row.dataset.ts) || 0;
      const sec = base + (ts ? Math.max(0, Math.floor((Date.now() - ts) / 1000)) : 0);
      const mm = String(Math.floor(sec / 60)).padStart(2, '0');
      const ss = String(sec % 60).padStart(2, '0');
      n.textContent = `${mm}:${ss}`;
    });
    // Đồng hồ còn lại của run: đếm lùi ngay ở renderer (không qua IPC).
    const rem = document.getElementById('maRemain');
    if (rem && ma.remain) {
      const left = Math.max(0, ma.remain.sec - Math.floor((Date.now() - ma.remain.ts) / 1000));
      rem.textContent = fmtDur(left);
    }
    if ((nodes.length || document.querySelectorAll('#maTimeline .ev-live').length) && !ma.tick) {
      ma.tick = setInterval(() => tickClocks(), 1000);
    } else if (!nodes.length && !document.querySelectorAll('#maTimeline .ev-live').length && ma.tick) {
      clearInterval(ma.tick);
      ma.tick = 0;
    }
  }

  function listBlock(name, arr) {
    if (!Array.isArray(arr) || !arr.length) return '';
    return `<div class="ma-list"><i>${FP.esc(name)}:</i> ${arr.map(x => FP.esc(x)).join(' · ')}</div>`;
  }

  // Dòng sự kiện: mặc định chỉ hiện sự kiện CÓ NGHĨA (ẩn nhịp tim), và mỗi task
  // đang chạy chỉ có MỘT dòng "đang làm" cập nhật tại chỗ (không append theo nhịp).
  const IMPORTANT_HIDDEN = new Set(['task_progress']);

  function renderTimeline(st) {
    const el = $('maTimeline');
    const all = (st.run && st.run.events) || [];
    const filter = ma.filter.get(st.tab.id) || 'important';
    const evs = filter === 'all' ? all : all.filter(e => !IMPORTANT_HIDDEN.has(e.type));
    const live = (st.run && st.run.progress) || [];
    if (!evs.length && !live.length) { el.innerHTML = '<div class="empty">Chưa có sự kiện.</div>'; return; }

    const liveHtml = live.map(p => {
      const isLeader = !p.taskId;
      const who = agentName(st, p.agentId) || '';
      const task = p.taskId ? ` ${p.taskId}` : '';
      const label = isLeader ? 'Leader đang chờ phản hồi' : 'đang làm';
      const tail = [p.idleSec ? `im ${p.idleSec}s` : '', p.extendedCount ? `gia hạn ${p.extendedCount}` : ''].filter(Boolean).join(' · ');
      return `<div class="ma-ev ev-live" data-live="1" data-base="${Number(p.elapsedSec) || 0}" data-ts="${Number(p.ts) || Date.now()}">
        <span class="t ma-live-clock">00:00</span>
        <span class="w">${FP.esc(who)}${FP.esc(task)}</span>
        <span class="k">${FP.esc(label)}</span>
        <span class="d">${FP.esc(tail)}</span>
      </div>`;
    }).join('');

    const evHtml = evs.slice(-120).map(e => {
      const time = new Date(e.ts).toLocaleTimeString('vi-VN', { hour12: false });
      const who = agentName(st, e.agentId) || '';
      const task = e.taskId ? ` ${e.taskId}` : '';
      const extra = describeEvent(e);
      return `<div class="ma-ev ev-${FP.esc(e.type)}" title="${FP.esc(extra)}">
        <span class="t">${FP.esc(time)}</span>
        <span class="w">${FP.esc(who)}${FP.esc(task)}</span>
        <span class="k">${FP.esc(EV_LABEL[e.type] || e.type)}</span>
        <span class="d">${FP.esc(extra)}</span>
      </div>`;
    }).join('');

    const btn = $('maFilterBtn');
    if (btn) btn.textContent = filter === 'all' ? 'Lọc: tất cả' : 'Lọc: quan trọng';
    el.innerHTML = liveHtml + evHtml;
    el.scrollTop = el.scrollHeight;
    tickClocks();
  }

  FP.maToggleFilter = function () {
    const t = activeMa();
    if (!t) return;
    const cur = ma.filter.get(t.id) || 'important';
    ma.filter.set(t.id, cur === 'all' ? 'important' : 'all');
    ma.sig = '';
    FP.maRender();
  };
  bind('maFilterBtn', () => FP.maToggleFilter());

  // D1: bấm vào một dòng để mở toàn văn (mặc định thu 2 dòng, không cắt cụt).
  {
    const tl = $('maTimeline');
    if (tl) tl.addEventListener('click', ev => {
      const row = ev.target.closest('.ma-ev');
      if (row) row.classList.toggle('open');
    });
  }

  function agentName(st, id) {
    if (!id) return '';
    const a = ((st.config && st.config.agents) || []).find(x => x.id === id);
    return a ? a.name : '';
  }

  function describeEvent(e) {
    switch (e.type) {
      case 'run_start': return `${(e.agents || []).length} agent · ${e.mode === 'fake' ? 'giả lập' : 'thật'}`;
      case 'plan': return `${(e.tasks || []).length} task${e.usedBackup ? ' · do Leader phụ lập' : ''}`;
      case 'task_queued': return `${e.title || ''}${e.attempt ? ` (lượt ${e.attempt})` : ''}`;
      case 'task_start': return `${e.title || ''} (lượt ${e.attempt || 1})`;
      case 'task_report': return e.error
        ? `${e.code ? `[${e.code}] ` : ''}${e.error}`
        : `worker: ${e.status || ''}`;
      case 'verdict': return `${e.verdict || ''}${e.summary ? ' — ' + e.summary : ''}`;
      case 'decision': return `${e.decision || ''} — ${e.reason || ''}`;
      case 'retry': return e.instruction || '';
      case 'limit_hit': return `${e.reason || ''} ${e.detail || ''}`;
      case 'agent_error': return `${e.code ? `[${e.code}] ` : ''}${e.error || ''}`;
      case 'task_progress': return `[heartbeat] đã ${e.elapsedSec || 0}s · im ${e.idleSec || 0}s · gia hạn ${e.extendedCount || 0}`;
      case 'idle_warning': return `im ${e.idleSec || 0}s — sắp nhắc trả báo cáo`;
      case 'extend': return `đã ${e.elapsedSec || 0}s · gia hạn lần ${e.extendedCount || 0}`;
      case 'max_task_hit': return `đã ${e.elapsedSec || 0}s — dừng task`;
      case 'idle_timeout_hit': return `im ${e.idleSec || 0}s — dừng agent`;
      case 'agent_busy_queued': return `chờ ${e.waitMs ? Math.round(e.waitMs / 1000) + 's · ' : ''}${e.count || 1} việc`;
      case 'report_batched': return `${e.count || 0} báo cáo trong 1 lượt`;
      case 'report_id_mismatch': return `muốn ${e.expect || '?'} nhưng báo cáo ghi ${e.got || '?'}`;
      case 'model_verify': return `${e.model || ''}${e.ok ? '' : ` — thực tế: ${e.actual || '?'}`}`;
      case 'ui_blocked': return `${e.what || 'modal'} đang mở — không gửi được`;
      case 'prompt_retry': return `lần ${e.attempt || 1}${e.what ? ' · ' + e.what : ''}`;
      case 'session_repin': return `ghim lại đúng phiên ${String(e.sessionId || '').slice(0, 8)} (trước đó đọc nhầm phiên agent khác)`;
      case 'rescue': return `nhắc trả báo cáo sau ${e.elapsedSec || 0}s (im ${e.idleSec || 0}s)`;
      case 'leader_switch': return `sang Leader phụ · lý do ${e.reason || ''}${e.queue ? ' (hàng đợi/503)' : ''}${e.stayOnBackup ? ' · ở lại phụ' : ''}`;
      case 'leader_switch_back': return `quay lại Leader chính · lý do ${e.reason || ''}`;
      case 'run_end': return `${END_LABEL[e.reason] || e.reason || ''}${e.summary ? ' — ' + String(e.summary).slice(0, 120) : ''}`;
      case 'cancelled': return e.reason || '';
      default: return '';
    }
  }

  // ------------------------------------------------------------ Leader stream (5.1)
  //
  // Dùng phần trống phía trên cho việc có nghĩa: lượt gần nhất của Leader
  // (kế hoạch / quyết định / kết luận) + trước khi chạy là tóm tắt cấu hình & gợi ý.
  const STREAM_SUGGEST = [
    'Đọc code base này, tìm 3 lỗi dễ vỡ nhất rồi sửa và chạy test.',
    'Tạo slide pptx 8 trang có morph từ các ảnh trong folder assets/.',
    'Dọn dead code trong src/ nhưng không đổi hành vi; chạy lại test sau mỗi bước.'
  ];

  function streamKind() {
    const id = (FP.activeTab() || {}).id;
    return ma.stream.get(id) || 'plan';
  }

  function renderStream(st) {
    const el = $('maStreamBody');
    if (!el) return;
    const run = st.run;
    const kind = streamKind();
    document.querySelectorAll('#maStreamTabs button').forEach(b => {
      b.classList.toggle('on', b.dataset.sk === kind);
    });
    const agents = (st.config && st.config.agents) || [];
    if (!run) {
      // Chưa chạy: tóm tắt cấu hình + gợi ý nhiệm vụ (không để trống).
      const lim = st.limits || {};
      const lead = agents.filter(a => a.role === 'leader');
      const workers = agents.filter(a => a.role === 'worker');
      const tester = agents.filter(a => a.role === 'tester');
      el.innerHTML = `<div class="ma-stream-sum">
          <div><b>${agents.length}</b> agent · <b>${lead.length}</b> Leader · <b>${workers.length}</b> Worker · <b>${tester.length}</b> Tester</div>
          <div class="ma-stream-models">${agents.map(a => `${FP.esc(a.name || a.id)}: <code>${FP.esc(a.model || '?')}</code>`).join(' · ')}</div>
          <div class="ma-stream-lim">vòng ≤ ${lim.maxRounds} · song song ${lim.maxWorkers} · dừng khi im ${lim.idleTimeoutSec}s · trần task ${lim.maxTaskSec}s</div>
        </div>
        <div class="ma-stream-sug">Thử: ${STREAM_SUGGEST.map(x => `<button type="button" class="ma-sug" data-sug="${FP.esc(x)}">${FP.esc(x)}</button>`).join('')}</div>`;
      return;
    }
    let html = '';
    if (kind === 'plan') {
      const ev = [...(run.events || [])].reverse().find(e => e.type === 'plan');
      const tasks = (run.tasks || []);
      html = tasks.length
        ? `<div class="ma-md">${tasks.map(t => `<div class="ma-stream-task"><b>${FP.esc(t.id)}</b> ${FP.esc(t.title)}${t.deps && t.deps.length ? ` <i>(sau ${FP.esc(t.deps.join(','))})</i>` : ''}</div>`).join('')}</div>`
          + (ev && ev.notes ? `<div class="ma-stream-note">${FP.esc(String(ev.notes).slice(0, 600))}</div>` : '')
        : '<div class="empty">Leader chưa lập kế hoạch.</div>';
    } else if (kind === 'decision') {
      const ds = (run.events || []).filter(e => e.type === 'decision').slice(-6).reverse();
      html = ds.length
        ? ds.map(e => `<div class="ma-stream-dec"><b>${FP.esc(e.decision || '')}</b>${e.reason ? ` — ${FP.esc(String(e.reason).slice(0, 220))}` : ''}</div>`).join('')
        : '<div class="empty">Chưa có quyết định nào.</div>';
    } else {
      html = run.finalSummary
        ? `<div class="ma-md">${FP.md(run.finalSummary)}</div>`
        : '<div class="empty">Chưa có kết luận của Leader.</div>';
    }
    el.innerHTML = html;
  }

  FP.maSetStream = function (kind) {
    const t = activeMa();
    if (!t) return;
    ma.stream.set(t.id, kind);
    ma.sig = '';
    FP.maRender();
  };

  // ------------------------------------------------------------ bố cục nhớ theo tab
  function applyMaLayout(st) {
    const body = $('maBody');
    const lay = st.layout || {};
    if (body) {
      const split = Number(lay.split);
      if (Number.isFinite(split) && split >= 0.15 && split <= 0.85) {
        body.style.setProperty('--ma-split', `${(split / (1 - split)).toFixed(3)}fr`);
      } else {
        body.style.removeProperty('--ma-split');
      }
    }
    if (FP.maMindApplyLayout) FP.maMindApplyLayout(st);
    const wrap = $('maMindWrap');
    if (wrap) {
      const open = !!lay.mindOpen;
      wrap.hidden = !open;
      const btn = $('maMindBtn');
      if (btn) btn.classList.toggle('on', open);
      if (open && FP.maMindRender) FP.maMindRender(st);
    }
    // Khung đồ thị tri thức: khi có giao diện React mới, React quản lý bật/tắt theo chế độ [ Đồ thị ]
    const gwrap = $('maGraphWrap');
    if (gwrap && FP.maGraphApplyLayout && !window.__FP_MA_SYNC__) FP.maGraphApplyLayout(st);
  }

  function saveLayout(patch) {
    const t = activeMa();
    if (!t) return;
    const st = stateOf(t.id);
    if (st) st.layout = { ...(st.layout || {}), ...patch };
    if (window.freePi.maLayout) window.freePi.maLayout(t.id, patch).catch(() => {});
  }

  function bindSplit(el, onMove, onDone) {
    const node = $(el);
    if (!node) return;
    node.addEventListener('mousedown', ev => {
      ev.preventDefault();
      document.body.classList.add('dragging-col');
      const move = e => onMove(e);
      const up = () => {
        document.removeEventListener('mousemove', move);
        document.removeEventListener('mouseup', up);
        document.body.classList.remove('dragging-col');
        onDone && onDone();
      };
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up);
    });
  }

  {
    let lastSplit = 0.5;
    bindSplit('maBodySplit', e => {
      const body = $('maBody');
      if (!body) return;
      const r = body.getBoundingClientRect();
      const x = Math.min(r.width - 280, Math.max(280, e.clientX - r.left));
      lastSplit = Math.min(0.85, Math.max(0.15, x / r.width));
      body.style.setProperty('--ma-split', `${(lastSplit / (1 - lastSplit)).toFixed(3)}fr`);
    }, () => saveLayout({ split: lastSplit }));

    bindSplit('maMindSplit', e => {
      const wrap = $('maMindWrap');
      if (!wrap) return;
      const panel = $('maPanel');
      const bottom = panel ? panel.getBoundingClientRect().bottom : window.innerHeight;
      const h = Math.max(120, bottom - e.clientY);
      wrap.style.setProperty('--ma-mind-h', `${Math.round(h)}px`);
      wrap.dataset.h = String(Math.round(h));
    }, () => {
      const wrap = $('maMindWrap');
      const h = Number(wrap && wrap.dataset.h);
      if (Number.isFinite(h) && h >= 120) saveLayout({ mindHeight: h });
    });
  }

  bind('maMindBtn', () => FP.maMindToggle());
  // Đổi sang cách xếp kế tiếp (3 cách dựng sẵn, xoay vòng 0→1→2→0); báo tên vừa áp dụng
  // ngay trên nút để người dùng biết có mấy cách và đang ở cách nào.
  bind('maMindReset', () => {
    const name = FP.maMindReset && FP.maMindReset();
    const btn = $('maMindReset');
    if (name && btn) {
      btn.setAttribute('title', `Đã xếp kiểu "${name}" · bấm để đổi cách xếp kế tiếp`);
      btn.classList.add('on');
      setTimeout(() => btn.classList.remove('on'), 1200);
    }
  });
  {
    const tabs = $('maStreamTabs');
    if (tabs) tabs.addEventListener('click', e => {
      const b = e.target.closest('button[data-sk]');
      if (b) FP.maSetStream(b.dataset.sk);
    });
    const body = $('maStreamBody');
    if (body) body.addEventListener('click', e => {
      const b = e.target.closest('.ma-sug');
      if (!b) return;
      $('maGoal').value = b.dataset.sug || '';
      if (FP.S.activeId) ma.goals.set(FP.S.activeId, $('maGoal').value);
      $('maGoal').focus();
    });
  }

  function renderFinal(st) {
    const el = $('maFinal');
    const run = st.run;
    if (!run || (!run.finalSummary && run.status !== 'finished')) { el.hidden = true; el.innerHTML = ''; return; }
    const ok = run.status === 'finished';
    el.hidden = false;
    el.className = `ma-final ${ok ? 'ok' : 'bad'}`;
    el.innerHTML = `<div class="ma-final-h">${ok ? 'Kết luận của Leader' : 'Kết thúc: ' + FP.esc(END_LABEL[run.endReason] || run.endReason || '')}</div>
      <div class="ma-final-b">${FP.md(run.finalSummary || run.error || '')}</div>`;
  }

  // ------------------------------------------------------------ chạy / dừng

  function packMaAttachments(baseGoal, atts) {
    if (!Array.isArray(atts) || !atts.length) return baseGoal;
    const blocks = [];
    for (const a of atts) {
      if (!a) continue;
      if (a.kind === 'image') {
        const loc = a.path || a.rel || a.name || 'image';
        blocks.push(`<attached_image name="${a.name || 'image'}" path="${loc}" />`);
      } else {
        const loc = a.rel || a.path || a.name || 'file';
        if (a.binary) {
          blocks.push(`<attached_file path="${loc}" binary="true" size="${a.size || 0}" />`);
        } else {
          const trunc = a.truncated ? ' truncated="true"' : '';
          blocks.push(`<attached_file path="${loc}"${trunc}>\n${String(a.content || '')}\n</attached_file>`);
        }
      }
    }
    const head = baseGoal || 'Phân tích và thực hiện yêu cầu dựa trên các tệp/hình ảnh đính kèm dưới đây:';
    return blocks.length ? `${head}\n\n${blocks.join('\n\n')}` : head;
  }

  FP.maStart = async function () {
    const t = activeMa();
    if (!t) return;
    const st = stateOf(t.id);
    if (!st) return;
    const rawGoal = (($('maReactGoalInput') && $('maReactGoalInput').value) || $('maGoal').value || ma.goals.get(t.id) || '').trim();
    const atts = typeof window.__FP_MA_GET_ATTACHMENTS__ === 'function'
      ? window.__FP_MA_GET_ATTACHMENTS__(t.id)
      : [];
    if (!rawGoal && (!atts || !atts.length)) {
      FP.toast('Chưa nhập nhiệm vụ hoặc tệp đính kèm cho Leader');
      const inp = $('maReactGoalInput') || $('maGoal');
      if (inp) inp.focus();
      return;
    }
    const goal = packMaAttachments(rawGoal, atts);
    ma.goals.set(t.id, rawGoal);
    if (!st.valid) { FP.toast('Cấu hình chưa hợp lệ — bấm ⚙ Cấu hình'); FP.openMaConfig(); return; }

    // Chế độ agent THẬT: hiển thị Modal xác nhận thiết kế hiện đại thay cho confirm() thô của OS.
    if (st.mode !== 'fake' && !ma.skipLaunchConfirm) {
      const lim = st.limits || {};
      const agents = st.config.agents || [];
      const roleCls = r => r === 'leader' ? 'leader' : r === 'tester' ? 'tester' : 'worker';
      const roleSvg = r => r === 'leader'
        ? '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m2 4 3 12h14l3-12-6 7-4-7-4 7-6-7zm3 16h14"/></svg>'
        : r === 'tester'
        ? '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 2v7.31"/><path d="M14 9.3V1.99"/><path d="M8.5 2h7"/><path d="M14 9.3a6.5 6.5 0 1 1-4 0"/><path d="M5.52 16h12.96"/></svg>'
        : '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg>';

      const rosterHtml = agents.map(a => {
        const rName = `${ROLE_LABEL[a.role] || a.role}${a.backup ? ' phụ' : ''}`;
        return `<div class="cfm-agent-row">
          <span class="cfm-role-pill ${roleCls(a.role)}">${roleSvg(a.role)}<span>${FP.esc(rName)}</span></span>
          <span class="cfm-agent-name">${FP.esc(a.name || a.id)}</span>
          <code class="cfm-agent-model">${FP.esc(a.model || 'chưa chọn')}</code>
        </div>`;
      }).join('');

      const attPill = (atts && atts.length)
        ? `<div class="cfm-att-banner"><svg viewBox="0 0 24 24" width="13.5" height="13.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg><span>Đính kèm <b>${atts.length}</b> tệp/hình ảnh ngữ cảnh gửi kèm cho Leader</span></div>`
        : '';

      const bodyHtml = `
        ${attPill}
        <div class="cfm-sec-label">Đội hình thực thi (${agents.length} Agent)</div>
        <div class="cfm-agent-list">${rosterHtml}</div>
        <div class="cfm-limits-grid">
          <div class="cfm-lim-box"><span>Vòng tối đa</span><b>${FP.esc(String(lim.maxRounds ?? 6))}</b></div>
          <div class="cfm-lim-box"><span>Song song</span><b>${FP.esc(String(lim.maxWorkers ?? 2))}</b></div>
          <div class="cfm-lim-box"><span>Dừng khi im</span><b>${FP.esc(String(lim.idleTimeoutSec ?? 120))}s</b></div>
          <div class="cfm-lim-box"><span>Trần mỗi task</span><b>${FP.esc(String(lim.maxTaskSec ?? 1800))}s</b></div>
        </div>
        <div class="cfm-credit-tip">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>
          <span>Các model trên sẽ sử dụng credits/token trực tiếp từ tài khoản đã kết nối của bạn.</span>
        </div>
      `;

      const ans = await FP.confirm({
        title: `Khởi chạy phiên Multi-Agent (${agents.length} Agent)`,
        subtitle: 'Điều phối tự động Leader · Worker · Tester trên dự án hiện tại',
        bodyHtml,
        okText: 'Khởi chạy ngay',
        okIcon: 'play',
        cancelText: 'Huỷ bỏ',
        tone: 'aurora',
        checkLabel: 'Không hỏi lại trong phiên mở ứng dụng này',
        withMeta: true
      });
      if (!ans || !ans.ok) return;
      if (ans.checked) ma.skipLaunchConfirm = true;
    }

    const r = await window.freePi.maStart(t.id, goal, true, !!$('maNewProject')?.checked);
    if (!r || !r.ok) { FP.toast((r && (r.error || r.code)) || 'không chạy được'); return; }
    if (typeof window.__FP_MA_CLEAR_ATTACHMENTS__ === 'function') {
      window.__FP_MA_CLEAR_ATTACHMENTS__(t.id);
    }
    // ma:start trả RUN STATE (phẳng: {runId, status, tasks, events...}), KHÔNG bọc trong
    // .run — khác với ma:get (tab state có {tab, valid, config, run}). Gán đúng shape,
    // nếu gán sai thì panel đứng ở "chưa chạy" và mọi event giữa run bị bỏ.
    if (r.state) st.run = r.state;
    ma.sig = '';
    FP.maRender();
    FP.renderTabs();
    // Lấy lại tab state chuẩn từ main (config/valid/limits mới nhất) — không chặn UI.
    FP.maLoad(t.id);
  };

  // Dừng run bằng code (không hỏi lại) — dùng cho test và cho nút Dừng sau khi đã xác nhận.
  FP.maAbort = async function (id) {
    const t = id ? { id } : activeMa();
    if (!t) return null;
    const r = await window.freePi.maAbort(t.id);
    const st = stateOf(t.id);
    if (r && r.state && st) st.run = r.state;
    ma.sig = '';
    FP.maRender();
    FP.renderTabs();
    return r;
  };

  // ------------------------------------------------------------ panel terminal (Phần C)

  const mt = { tabId: null, key: '', timer: 0 };
  FP.maTermTabId = () => mt.tabId;

  // ApiRunner.liveStatus() trả 'exited' khi agent đã chết; thiếu nhãn này thì
  // panel in thẳng chữ 'exited' thay vì giải thích bằng tiếng Việt.
  const termNote = s => ({
    not_booted: 'chưa khởi động (agent chỉ boot khi được giao việc)',
    running: 'đang chạy', idle: 'chờ việc', stopped: 'đã dừng', exited: 'agent đã thoát', error: 'lỗi / agent đã thoát'
  })[s] || s || '';

  FP.maTermOpen = async function (tabId) {
    mt.tabId = tabId;
    if (FP.applyTermDock) FP.applyTermDock(true);
    let st = stateOf(tabId);
    if (!st) st = await refreshState(tabId);
    const agents = (st && st.config && st.config.agents) || [];
    const bar = $('maTermBar');
    bar.hidden = false;
    const valid = mt.key === 'log' || agents.some(a => `a:${a.id}` === mt.key);
    if (!valid) mt.key = agents.length ? `a:${agents[0].id}` : 'log';
    const btn = (k, label) => `<button type="button" class="ma-term-tab${mt.key === k ? ' on' : ''}" data-k="${FP.esc(k)}">${FP.esc(label)}</button>`;
    bar.innerHTML = agents.map(a => btn(`a:${a.id}`, `${ROLE_LABEL[a.role] || a.role}${a.backup ? ' (phụ)' : ''}`)).join('')
      + btn('log', 'Run log')
      + '<span class="term-note" id="maTermNote">chỉ đọc</span>';
    bar.querySelectorAll('.ma-term-tab').forEach(b => b.addEventListener('click', () => {
      mt.key = b.dataset.k;
      bar.querySelectorAll('.ma-term-tab').forEach(x => x.classList.toggle('on', x.dataset.k === mt.key));
      if (FP.resetTermPanel) FP.resetTermPanel();
      FP.maTermRefresh();
    }));
    if (FP.resetTermPanel) FP.resetTermPanel();
    await FP.maTermRefresh();
    if (!mt.timer) mt.timer = setInterval(() => { FP.maTermRefresh().catch(() => {}); }, 1500);
  };

  FP.maTermClose = function () {
    if (FP.applyTermDock) FP.applyTermDock(false);    if (mt.timer) { clearInterval(mt.timer); mt.timer = 0; }
    mt.tabId = null;
    const bar = $('maTermBar');
    if (bar) { bar.hidden = true; bar.innerHTML = ''; }
    if (FP.resetTermPanel) FP.resetTermPanel();
  };

  // Mở thẳng terminal của MỘT agent (click node MindMap → mục C đã làm).
  FP.maTermPickAgent = function (agentId) {
    const tabId = mt.tabId || (FP.activeTab() || {}).id;
    if (!tabId || !agentId) return;
    mt.tabId = tabId;
    mt.key = `a:${agentId}`;
    if (FP.resetTermPanel) FP.resetTermPanel();
    if (typeof FP.maTermOpen === 'function') {
      FP.maTermOpen(tabId).then(() => {
        const bar = $('maTermBar');
        if (bar) bar.querySelectorAll('.ma-term-tab').forEach(x => x.classList.toggle('on', x.dataset.k === mt.key));
        FP.maTermRefresh();
      }).catch(() => {});
    }
  };

  FP.maTermRefresh = async function () {
    const tabId = mt.tabId;
    if (!tabId) return;
    const panel = $('termPanel');
    if (!panel || panel.hidden) { FP.maTermClose(); return; }
    const note = $('maTermNote');
    const st = stateOf(tabId);
    const run = (st && st.run) || null;
    if (mt.key === 'log') {
      const evs = (run && run.events) || [];
      const lines = evs.length ? evs.slice(-80).map(e => {
        const t = new Date(e.ts).toLocaleTimeString('vi-VN', { hour12: false });
        const d = describeEvent(e);
        return { text: `${t} ${EV_LABEL[e.type] || e.type}${e.taskId ? ' ' + e.taskId : ''}${d ? ' — ' + d : ''}` };
      }) : [{ text: '(chưa có sự kiện — bấm ▶ Chạy để bắt đầu run)' }];
      if (note) note.textContent = `${evs.length} sự kiện${run && run.logFile ? ' · ' + run.logFile : ''}`;
      FP.renderTermPanel(lines);
      return;
    }
    const agentId = String(mt.key).slice(2);
    const r = await window.freePi.maTermSnapshot(tabId, agentId);
    if (!r || !r.ok) {
      if (note) note.textContent = (r && (r.error || r.code)) || 'không đọc được màn hình agent này';
      FP.renderTermPanel([]);
      return;
    }
    if (note) note.textContent = `${r.name} · ${termNote(r.status)} · chỉ đọc`;
    if ((r.lines || []).length) { FP.renderTermPanel(r.lines); }
    // Agent chưa chạy lượt nào (hoặc vừa boot): panel rỗng thì không theo dõi được gì.
    // Lấy sự kiện run của CHÍNH agent đó làm nhật ký tạm, có mốc giờ.
    else {
      const mine = ((run && run.events) || []).filter(e => e.agentId === agentId).slice(-60);
      if (mine.length) {
        FP.renderTermPanel(mine.map(e => {
          const t = new Date(e.ts).toLocaleTimeString('vi-VN', { hour12: false });
          const d = describeEvent(e);
          return { text: `${t} ${EV_LABEL[e.type] || e.type}${e.taskId ? ' ' + e.taskId : ''}${d ? ' — ' + d : ''}` };
        }));
      } else { FP.renderTermPanel([{ text: `(${termNote(r.status)})` }]); }
    }
  };

  FP.maStop = async function () {
    const t = activeMa();
    if (!t) return;
    const ok = await FP.confirm({
      title: 'Dừng phiên Multi-Agent đang chạy?',
      message: 'Toàn bộ tiến trình điều phối và các Agent đang thực thi công việc trong tab này sẽ dừng lại ngay lập tức.',
      okText: 'Dừng phiên ngay',
      okIcon: 'stop',
      cancelText: 'Tiếp tục chạy',
      tone: 'danger'
    });
    if (!ok) return;
    const r = await FP.maAbort(t.id);
    if (!r || !r.ok) FP.toast((r && r.error) || 'không dừng được');
  };

  // ------------------------------------------------------------ sự kiện từ main

  window.freePi.onMaEvent(ev => {
    if (!ev || !ev.runId) return;
    let hit = null;
    for (const [id, st] of ma.states) {
      if (st.run && st.run.runId === ev.runId) { hit = { id, st }; break; }
    }
    if (!hit) return;
    hit.st.run.events = hit.st.run.events || [];
    hit.st.run.events.push(ev);
    if (hit.st.run.events.length > 200) hit.st.run.events.splice(0, hit.st.run.events.length - 200);
    // A4: nhớ chỉ số tiến triển để thanh task hiện "im Ns · gia hạn N".
    if (['task_progress', 'rescue', 'extend', 'idle_warning'].includes(ev.type) && ev.taskId) {
      ma.prog.set(ev.taskId, {
        elapsedSec: ev.elapsedSec || 0, idleSec: ev.idleSec || 0, extendedCount: ev.extendedCount || 0, ts: ev.ts
      });
    }
    if (ev.type === 'task_start' && ev.taskId) ma.prog.delete(ev.taskId);
    if (ev.type === 'run_end') {
      hit.st.run.status = ev.ok ? 'finished' : (ev.reason === 'cancelled' ? 'stopped' : 'failed');
      if (ev.summary) hit.st.run.finalSummary = ev.summary;
      hit.st.lastRun = { runId: ev.runId, status: hit.st.run.status, endReason: ev.reason, goal: hit.st.run.goal };
    }
    // MindMap: hiệu ứng chữ chạy dọc dây khi có event giao tiếp (5.2).
    if (FP.maMindSignal) FP.maMindSignal(ev, hit.st);
    if (window.__FP_MA_SIGNAL__) window.__FP_MA_SIGNAL__(ev, hit.st);
    scheduleRefresh(hit.id);
    if (S.activeId === hit.id) { ma.sig = ''; FP.maRender(); }
    FP.renderTabs();
  });

  window.freePi.onMaDone(({ id }) => { if (id) FP.maLoad(id); });

  // ------------------------------------------------------------ nút trên panel

  document.addEventListener('DOMContentLoaded', () => {});
  bind('maRunBtn', () => FP.maStart());
  bind('maStopBtn', () => FP.maStop());
  bind('maCfgBtn', () => FP.openMaConfig());
  {
    const goalEl = $('maGoal');
    if (goalEl) {
      goalEl.addEventListener('input', () => { if (S.activeId) ma.goals.set(S.activeId, goalEl.value); });
      // Enter = chạy (giống composer của tab thường), Shift+Enter = xuống dòng.
      goalEl.addEventListener('keydown', e => {
        if (e.key !== 'Enter' || e.shiftKey || e.ctrlKey || e.altKey || e.isComposing) return;
        e.preventDefault();
        FP.maStart();
      });
    }
  }

  // ------------------------------------------------------------ hộp thoại cấu hình

  const THINK_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
  const clone = o => JSON.parse(JSON.stringify(o || {}));

  async function refreshState(id) {
    const r = await window.freePi.maGet(id);
    if (r && r.ok && r.state) { ma.states.set(id, r.state); return r.state; }
    return null;
  }

  async function loadCatalog() {
    const note = $('maCatalogNote');
    if (note) note.textContent = 'Đang tải danh sách model khả dụng…';
    const r = await window.freePi.maCatalog();
    if (r && r.ok && Array.isArray(r.models) && r.models.length) {
      ma.catalog = { models: r.models, total: r.total || r.models.length };
      ma.catalogErr = '';
      if (note) note.textContent = `${ma.catalog.models.length} model sẵn sàng trong Dominus${r.stale ? ' (cache)' : ''}`;
      if (note && r.stale && r.error) note.title = `API lỗi: ${r.error}`;
    } else {
      ma.catalog = null;
      ma.catalogErr = (r && (r.error || r.code)) || 'không đọc được danh sách model';
      if (note) note.textContent = `${ma.catalogErr}`;
      if (note) note.title = 'Mở mục Kết nối API để thêm nhà cung cấp và tải danh sách model';
    }
    return ma.catalog;
  }

  function modelOptions(selected) {
    const models = (ma.catalog && ma.catalog.models) || [];
    const out = ['<option value="">— chọn model —</option>'];
    const byProv = new Map();
    for (const m of models) {
      const p = String(m.provider || 'free-pi');
      if (!byProv.has(p)) byProv.set(p, []);
      byProv.get(p).push(m);
    }
    for (const [prov, list] of byProv) {
      const shownProv = FP.displayProviderName ? FP.displayProviderName(prov) : prov;
      out.push(`<optgroup label="${FP.esc(shownProv)}">`);
      for (const m of list) {
        const ref = `${prov}/${m.id}`;
        const badge = m.access === 'premium_only' ? ' · premium' : (m.usage ? ` · ${m.usage}×` : '');
        const name = m.label && m.label !== m.id ? `${m.label} (${m.id})` : m.id;
        out.push(`<option value="${FP.esc(ref)}"${ref === selected ? ' selected' : ''}>${FP.esc(name + badge)}</option>`);
      }
      out.push('</optgroup>');
    }
    // Model đang lưu mà không còn trong catalog (đổi key/máy): vẫn hiện để không mất cấu hình.
    if (selected && !models.some(m => `${m.provider}/${m.id}` === selected)) {
      out.push(`<option value="${FP.esc(selected)}" selected>${FP.esc(selected)} (ngoài catalog)</option>`);
    }
    return out.join('');
  }

  function updateCounts() {
    const el = $('maCfgSub');
    if (!el) return;
    const agents = (ma.draft && ma.draft.agents) || [];
    const n = r => agents.filter(a => a.role === r).length;
    const lead = agents.filter(a => a.role === 'leader');
    const c = lead.filter(a => a.primary && !a.backup).length;
    const b = lead.filter(a => a.backup && !a.primary).length;
    el.textContent = `Leader ${n('leader')}/2 (chính ${c} · phụ ${b}) · Worker ${n('worker')} · Tester ${n('tester')}/1`;
  }

  function renderAgentRows() {
    const el = $('maAgentsEdit');
    const agents = (ma.draft && ma.draft.agents) || [];
    if (!agents.length) {
      el.innerHTML = '<div class="empty">Chưa có agent — bấm “＋ Thêm Worker”.</div>';
      updateCounts();
      return;
    }
    el.innerHTML = agents.map((a, i) => `
      <div class="ma-row" data-i="${i}">
        <select class="ma-f-role">${['leader', 'worker', 'tester'].map(r => `<option value="${r}"${a.role === r ? ' selected' : ''}>${ROLE_LABEL[r]}</option>`).join('')}</select>
        <input class="ma-f-name" value="${FP.esc(a.name || '')}" placeholder="tên" maxlength="40">
        <select class="ma-f-model">${modelOptions(a.model || '')}</select>
        <select class="ma-f-think">${THINK_LEVELS.map(l => `<option value="${l}"${(a.thinking || 'medium') === l ? ' selected' : ''}>${l}</option>`).join('')}</select>
        ${a.role === 'leader' && agents.filter(x => x.role === 'leader').length > 1
          ? `<select class="ma-f-leadflag" title="Leader chính hay dự phòng">
               <option value="primary"${a.primary && !a.backup ? ' selected' : ''}>chính</option>
               <option value="backup"${a.backup && !a.primary ? ' selected' : ''}>phụ</option>
             </select>` : ''}
        <button class="ma-f-del" type="button" title="Xoá agent">×</button>
      </div>`).join('');

    el.querySelectorAll('.ma-row').forEach(row => {
      const i = +row.dataset.i;
      row.querySelector('.ma-f-role').addEventListener('change', e => {
        ma.draft.agents[i].role = e.target.value;
        // Đổi vai trò → bỏ cờ Leader cũ để không dính "phụ" vô lý.
        delete ma.draft.agents[i].primary;
        delete ma.draft.agents[i].backup;
        fixLeaderFlags();
        renderAgentRows();
      });
      row.querySelector('.ma-f-name').addEventListener('input', e => { ma.draft.agents[i].name = e.target.value.slice(0, 40); });
      row.querySelector('.ma-f-model').addEventListener('change', e => { ma.draft.agents[i].model = e.target.value; });
      row.querySelector('.ma-f-think').addEventListener('change', e => { ma.draft.agents[i].thinking = e.target.value; });
      const flag = row.querySelector('.ma-f-leadflag');
      if (flag) flag.addEventListener('change', e => {
        ma.draft.agents[i].primary = e.target.value === 'primary';
        ma.draft.agents[i].backup = e.target.value === 'backup';
        fixLeaderFlags(i);
        renderAgentRows();
      });
      row.querySelector('.ma-f-del').addEventListener('click', e => {
        const idx = +e.target.closest('.ma-row').dataset.i;
        ma.draft.agents.splice(idx, 1);
        fixLeaderFlags();
        renderAgentRows();
      });
    });
    updateCounts();
  }

  // Chỉ 1 Leader chính + tối đa 1 phụ; 1 Leader thì mặc định là chính.
  function fixLeaderFlags(justSet = -1) {
    const lead = (ma.draft.agents || []).filter(a => a.role === 'leader');
    lead.forEach(a => { if (!a.primary && !a.backup) { a.primary = true; a.backup = false; } });
    if (lead.length === 1) { lead[0].primary = true; lead[0].backup = false; return; }
    if (lead.length === 2) {
      const prim = lead.filter(a => a.primary && !a.backup);
      if (prim.length !== 1) {
        // Giữ đúng 1 chính: ưu tiên cái người dùng vừa đặt, còn lại thành phụ.
        const keep = justSet >= 0 && lead[justSet] ? lead[justSet] : lead[0];
        lead.forEach(a => { a.primary = a === keep; a.backup = a !== keep; });
      } else {
        lead.forEach(a => { if (a !== prim[0]) { a.primary = false; a.backup = true; } });
      }
    }
  }

  function renderLimits(st) {
    const def = (st.defaults && st.defaults.limits) || {};
    const rng = (st.defaults && st.defaults.ranges) || {};
    const cur = ma.draft.limits || def;
    const rows = [
      ['maxWorkers', 'Worker chạy song song'],
      ['maxRounds', 'Số vòng điều phối tối đa'],
      ['maxRetries', 'Số lần làm lại mỗi task'],
      ['reportRetries', 'Số lần xin lại báo cáo sai schema'],
      ['idleTimeoutSec', 'Dừng khi agent KHÔNG tiến triển (giây)'],
      ['maxTaskSec', 'Trần cứng thời gian 1 task (giây)'],
      ['turnQuietMs', 'Im lặng coi như xong lượt (mili-giây)'],
      ['runTimeoutSec', 'Timeout cả run (giây)'],
      ['maxOutputChars', 'Trần ký tự output mỗi agent'],
      ['maxTasks', 'Trần số task mỗi kế hoạch'],
      ['modelBootRetries', 'Số lần boot lại khi model không áp được'],
      ['leaderSoftTimeoutSec', 'Leader chậm quá (giây) → chuyển phụ'],
      ['leaderFailoverSec', 'Chờ tối đa cho Leader phụ (giây)'],
      ['leaderMaxFailovers', 'Số lần chuyển Leader tối đa /run']
    ];
    const bkTpl = `<label class="ma-lim"><span>Quay lại Leader chính sau khi phụ trả lời</span>
      <input class="ma-f-lim-bool" data-k="leaderSwitchBack" type="checkbox"${cur.leaderSwitchBack === false ? '' : ' checked'}>
      <i>bỏ chọn = dùng phụ tới hết run</i></label>`;
    $('maLimits').innerHTML = rows.map(([k, label]) => {
      const r = rng[k] || [];
      return `<label class="ma-lim"><span>${FP.esc(label)}</span>
        <input class="ma-f-lim" data-k="${k}" type="number" min="${r[0] !== undefined ? r[0] : ''}" max="${r[1] !== undefined ? r[1] : ''}" value="${Number(cur[k] !== undefined ? cur[k] : (def[k] || 0))}">
        <i>${r.length ? `${r[0]}–${r[1]}` : ''}</i></label>`;
    }).join('') + bkTpl;
    $('maLimits').querySelectorAll('.ma-f-lim').forEach(inp => inp.addEventListener('input', e => {
      const n = Number(e.target.value);
      if (Number.isFinite(n)) ma.draft.limits[e.target.dataset.k] = n;
    }));
    const bool = $('maLimits').querySelector('.ma-f-lim-bool');
    if (bool) bool.addEventListener('change', e => { ma.draft.limits[e.target.dataset.k] = !!e.target.checked; });
  }

  function renderTemplates() {
    const t = ma.draft.templates || {};
    $('maTplLeader').value = t.leader || '';
    $('maTplWorker').value = t.workerReport || '';
    $('maTplTester').value = t.testerReport || '';
    $('maTplAccept').value = t.acceptance || '';
  }

  function collectTemplates() {
    return {
      leader: $('maTplLeader').value,
      workerReport: $('maTplWorker').value,
      testerReport: $('maTplTester').value,
      acceptance: $('maTplAccept').value
    };
  }

  FP.openMaConfig = async function () {
    const t = activeMa();
    if (!t) return;
    let st = stateOf(t.id);
    if (!st) st = await refreshState(t.id);
    if (!st) { FP.toast('không đọc được cấu hình tab này'); return; }

    ma.draft = clone(st.config || { agents: [] });
    ma.draft.agents = Array.isArray(ma.draft.agents) ? ma.draft.agents : [];
    ma.draft.limits = Object.assign({}, (st.defaults && st.defaults.limits) || {}, st.config.limits || {});
    ma.draft.templates = Object.assign({}, (st.defaults && st.defaults.templates) || {}, st.config.templates || {});

    $('maCfgDlg').hidden = false;
    $('maCfgStatus').textContent = '';
    renderLimits(st);
    renderTemplates();
    renderAgentRows();
    if (!ma.catalog) await loadCatalog();
    renderAgentRows();            // vẽ lại để model đã lưu hiện đúng trong danh sách
  };

  FP.closeMaConfig = function () { $('maCfgDlg').hidden = true; };

  bind('maCfgClose', () => FP.closeMaConfig());
  bind('maAddAgent', () => {
    if (!ma.draft) return;
    const n = ma.draft.agents.filter(a => a.role === 'worker').length + 1;
    ma.draft.agents.push({ id: `w${Date.now().toString(36)}`, role: 'worker', name: `Worker ${n}`, model: '', thinking: 'minimal' });
    renderAgentRows();
  });
  bind('maAddLeader', () => {
    if (!ma.draft) return;
    const leads = ma.draft.agents.filter(a => a.role === 'leader');
    if (leads.length >= 2) { FP.toast('Đã có Leader chính + phụ (tối đa 2)'); return; }
    ma.draft.agents.forEach(a => { if (a.role === 'leader') { a.primary = true; a.backup = false; } });
    ma.draft.agents.push({
      id: `lb${Date.now().toString(36)}`, role: 'leader', name: 'Leader phụ',
      model: '', thinking: 'high', primary: false, backup: true
    });
    fixLeaderFlags();
    renderAgentRows();
  });
  bind('maTplReset', () => {
    const t = activeMa();
    const st = t && stateOf(t.id);
    const def = (st && st.defaults && st.defaults.templates) || {};
    ma.draft.templates = clone(def);
    renderTemplates();
  });
  bind('maCfgSave', async () => {
    const t = activeMa();
    if (!t || !ma.draft) return;
    const cfg = {
      agents: (ma.draft.agents || []).map(a => ({
        id: a.id, role: a.role, name: a.name, model: String(a.model || '').trim(), thinking: a.thinking,
        ...(a.role === 'leader' ? { primary: !!a.primary && !a.backup, backup: !!a.backup && !a.primary } : {})
      })),
      limits: ma.draft.limits,
      templates: collectTemplates()
    };
    const r = await window.freePi.maConfigure(t.id, cfg);
    if (r && r.ok) {
      const st = stateOf(t.id);
      if (st) { st.config = cfg; st.valid = true; st.errors = []; }
      FP.closeMaConfig();
      ma.sig = '';
      FP.maRender();
      FP.renderTabs();
      FP.toast('Đã lưu cấu hình Multi-agent');
      return;
    }
    const errs = (r && r.errors) || [];
    $('maCfgStatus').innerHTML = errs.length
      ? errs.map(e => FP.esc(e.message)).join(' · ')
      : FP.esc((r && r.error) || 'không lưu được cấu hình');
    if (r && r.state) ma.states.set(t.id, r.state);
  });

  bind('maTopSessions', () => {
    if (FP.toggleSessionsPanel) FP.toggleSessionsPanel(true);
  });
  bind('maTopConfig', () => {
    if (FP.openMaConfig) FP.openMaConfig();
  });
})(window.FP);
