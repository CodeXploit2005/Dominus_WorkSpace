// Renderer — Auto-Morphing Workspace (Tự biến hình giao diện theo ngữ cảnh làm việc).
//
// Nguyên tắc thiết kế:
//   · Không bao giờ giật màn hình hay ẩn mất công cụ quen tay của người dùng
//   · Khi hỏi đáp thuần → chế độ Tập trung (focus) tĩnh lặng, gọn mắt
//   · Khi AI suy luận / stream → nhịp ánh sáng nhẹ quanh tâm điểm (thinking)
//   · Khi AI chạy công cụ / sửa file → tự mở mượt dải ngữ cảnh (#morphStrip) tóm tắt thao tác
//     và cho phép bấm nhảy thẳng tới kết quả công cụ; khi xong tự thu gọn dịu mắt
//   · Khi ở tab Multi-Agent → đồng bộ trạng thái đội hình (swarm)
window.FP = window.FP || {};

(function (FP) {
  const $ = id => document.getElementById(id);

  const CODE_TOOLS = new Set([
    'read', 'write', 'edit', 'bash', 'grep', 'glob', 'ls', 'todo',
    'graph_query', 'graph_path', 'graph_explain', 'graph_affected', 'graph_god_nodes', 'graph_rebuild'
  ]);

  const dismissedTurns = new Map(); // tabId -> turnKey đã bấm ẩn thủ công

  function analyzeRecentTurn(messages) {
    if (!Array.isArray(messages) || !messages.length) {
      return { hasTools: false, runningTools: 0, totalTools: 0, toolNames: [], hasLiveText: false, turnKey: '' };
    }
    // Tìm vị trí tin user gần nhất để chỉ tóm tắt lượt làm việc hiện tại
    let startIdx = 0;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i] && messages[i].role === 'user') { startIdx = i; break; }
    }

    const counts = new Map();
    let totalTools = 0;
    let failedTools = 0;
    let runningTools = 0;
    let hasLiveText = false;

    for (let i = startIdx; i < messages.length; i++) {
      const m = messages[i];
      if (!m) continue;
      if (m.role === 'assistant') {
        if (m.live) hasLiveText = true;
        for (const p of (m.parts || [])) {
          if (!p) continue;
          if (p.kind === 'tool') {
            totalTools++;
            if (m.live && p.done && FP.toolFailed(p)) failedTools++;
            const nm = String(p.name || 'tool').trim();
            counts.set(nm, (counts.get(nm) || 0) + 1);
            if (p.running && !p.done && p.output == null) runningTools++;
          }
        }
      } else if (m.role === 'toolResult') {
        if (FP.toolFailed({name:m.name, output:m.text})) failedTools++;
        const nm = String(m.name || 'tool').trim();
        if (!counts.has(nm)) {
          counts.set(nm, 1);
          totalTools++;
        }
      }
    }

    const toolNames = [...counts.entries()].map(([name, count]) => ({
      name,
      count,
      isCode: CODE_TOOLS.has(name.toLowerCase())
    }));

    return {
      hasTools: totalTools > 0,
      runningTools,
      totalTools,
      failedTools,
      toolNames,
      hasLiveText,
      turnKey: `${startIdx}:${totalTools > 0 ? 1 : 0}`
    };
  }

  function setFlow(mode, label, pillTone) {
    document.documentElement.dataset.flow = mode;
    const pill = $('morphPill');
    const lbl = $('morphLabel');
    if (lbl) lbl.textContent = label;
    if (pill) {
      pill.className = `morph-pill ${pillTone || 'm-focus'}`;
      const on = typeof FP.isAutoMorphEnabled === 'function' ? FP.isAutoMorphEnabled() : true;
      pill.title = on
        ? `Tự biến hình đang BẬT (${label}) — bấm để mở AI UI Studio`
        : 'Tự biến hình đang TẮT — bấm để mở AI UI Studio';
    }
  }

  FP.syncMorphWorkspace = function () {
    const autoOn = typeof FP.isAutoMorphEnabled === 'function' ? FP.isAutoMorphEnabled() : true;
    const tab = typeof FP.activeTab === 'function' ? FP.activeTab() : null;
    const strip = $('morphStrip');

    if (!autoOn) {
      setFlow('manual', 'Bố cục tĩnh', 'm-off');
      if (strip) strip.hidden = true;
      return;
    }

    if (!tab) {
      setFlow('focus', 'Tự thích ứng', 'm-focus');
      if (strip) strip.hidden = true;
      return;
    }

    if (tab.kind === 'multiagent') {
      const maSt = FP.MA && FP.MA.states && FP.MA.states.get(tab.id);
      const st = maSt && maSt.run && maSt.run.status;
      if (st === 'running' || st === 'planning') {
        setFlow('swarm', 'Đội hình đang chạy', 'm-swarm is-live');
      } else if (st === 'finished') {
        setFlow('swarm', 'Đa tác tử · Xong', 'm-swarm');
      } else {
        setFlow('swarm', 'Đa tác tử', 'm-swarm');
      }
      if (strip) strip.hidden = true;
      return;
    }

    const v = typeof FP.activeView === 'function' ? FP.activeView() : null;
    const st = typeof FP.tabState === 'function' ? FP.tabState(tab) : { kind: 'ready' };
    const working = st.kind === 'working' || !!(v && v.sending);
    const info = analyzeRecentTurn(v && v.messages);

    if (info.hasTools) {
      const lbl = info.runningTools > 0 || working
        ? `Đang xử lý · ${info.totalTools} bước`
        : `Phiên mã nguồn · ${info.totalTools}`;
      setFlow('coding', lbl, working ? 'm-coding is-live' : 'm-coding');

      const dismissed = dismissedTurns.get(tab.id) === info.turnKey;
      if (strip) {
        if (dismissed) {
          strip.hidden = true;
        } else {
          strip.hidden = false;
          strip.classList.toggle('is-live', working || info.runningTools > 0);
          const titleEl = $('msTitle');
          const subEl = $('msSummary');
          const chipsEl = $('msChips');
          if (titleEl) {
            titleEl.textContent = (working || info.runningTools > 0)
              ? 'Không gian Sửa mã trực tiếp'
              : 'Tóm tắt thao tác phiên';
          }
          if (subEl) {
            subEl.textContent = info.runningTools > 0
              ? `${info.runningTools} đang chạy · tổng ${info.totalTools} bước`
              : info.failedTools ? `${info.totalTools} bước · ${info.failedTools} chưa thành công`
              : `${info.totalTools} bước đã chạy`;
          }
          if (chipsEl) {
            chipsEl.innerHTML = info.toolNames.slice(0, 5).map(t =>
              `<button type="button" class="ms-chip" data-ms-jump="1" title="Cuộn tới chi tiết công cụ ${FP.esc(t.name)}"><span>${FP.esc(t.name)}</span>${t.count > 1 ? `<i>×${t.count}</i>` : ''}</button>`
            ).join('');
          }
        }
      }
      return;
    }

    if (strip) strip.hidden = true;
    if (working || info.hasLiveText) {
      setFlow('thinking', 'Đang suy luận', 'm-thinking is-live');
    } else {
      setFlow('focus', 'Tự thích ứng', 'm-focus');
    }
  };

  // Gắn sự kiện tương tác cho nút Morph Pill & dải ngữ cảnh
  const pill = $('morphPill');
  if (pill) {
    pill.addEventListener('click', () => {
      if (typeof FP.openTheme === 'function') FP.openTheme('studio');
    });
  }

  const msStudio = $('msOpenStudio');
  if (msStudio) {
    msStudio.addEventListener('click', () => {
      if (typeof FP.openTheme === 'function') FP.openTheme('studio');
    });
  }

  const msDismiss = $('msDismiss');
  if (msDismiss) {
    msDismiss.addEventListener('click', () => {
      const tab = FP.activeTab && FP.activeTab();
      const v = FP.activeView && FP.activeView();
      if (tab) {
        const info = analyzeRecentTurn(v && v.messages);
        dismissedTurns.set(tab.id, info.turnKey);
      }
      if ($('morphStrip')) $('morphStrip').hidden = true;
    });
  }

  const msChips = $('msChips');
  if (msChips) {
    msChips.addEventListener('click', e => {
      const chip = e.target.closest('[data-ms-jump]');
      if (!chip) return;
      const chat = $('chat');
      if (!chat) return;
      const blocks = chat.querySelectorAll('details.progress');
      const target = chat.querySelector('details.act-live') || blocks[blocks.length - 1];
      if (target) {
        target.open = true;
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    });
  }
})(window.FP);
