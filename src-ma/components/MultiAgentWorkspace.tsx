import React, { useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { useMaStore } from '../store';
import { MaTopBar } from './MaTopBar';
import { AgentsTreePane } from './AgentsTreePane';
import { AgentFlowMindMap } from './AgentFlowMindMap';
import { CenterStreamAndTasks } from './CenterStreamAndTasks';
import { EventTimelinePane } from './EventTimelinePane';

export const MultiAgentWorkspace: React.FC = () => {
  const activeTabId = useMaStore((s) => s.activeTabId);
  const tabState = useMaStore((s) => s.tabState);
  const viewMode = useMaStore((s) => s.viewMode);
  const setViewMode = useMaStore((s) => s.setViewMode);
  const colLayout = useMaStore((s) => s.colLayout);
  const updateColLayout = useMaStore((s) => s.updateColLayout);
  const shortcutOpen = useMaStore((s) => s.shortcutOpen);
  const setShortcutOpen = useMaStore((s) => s.setShortcutOpen);
  const autoMorph = useMaStore((s) => s.autoMorph);
  const setStreamTab = useMaStore((s) => s.setStreamTab);
  const tickNow = useMaStore((s) => s.tickNow);

  const leftColRef = useRef<HTMLDivElement | null>(null);
  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const prevRunStatusRef = useRef<string>('');

  const runStatus = tabState?.run?.status || 'idle';
  const running = runStatus === 'running' || runStatus === 'planning';

  // Auto-Morphing Workspace: tự chuyển nhịp mượt theo pha chạy của đội hình Agent
  useEffect(() => {
    const prev = prevRunStatusRef.current;
    prevRunStatusRef.current = runStatus;
    if (!autoMorph || prev === runStatus) return;

    if (runStatus === 'planning') {
      setStreamTab('plan');
    } else if (runStatus === 'running') {
      if (colLayout.leftTopRatio > 0.56) {
        updateColLayout({ leftTopRatio: 0.48 }, false);
      }
    } else if (runStatus === 'finished' && (prev === 'running' || prev === 'planning')) {
      setViewMode('plan');
      setStreamTab('final');
    }
  }, [runStatus, autoMorph, colLayout.leftTopRatio, setStreamTab, setViewMode, updateColLayout]);

  const liveStage = (() => {
    if (!running) return 'idle';
    const tasks = tabState?.run?.tasks || [];
    const agents = tabState?.config?.agents || [];
    const tester = agents.find((a) => a.role === 'tester');
    const prog = tabState?.run?.progress || [];
    const testingNow =
      (tester && prog.some((p) => p.agentId === tester.id && !p.done)) ||
      tasks.some((t) => t.status === 'waiting');
    if (testingNow) return 'testing';
    if (tasks.some((t) => t.status === 'running')) return 'working';
    return 'planning';
  })();

  // Đồng hồ 1 giây chỉ chạy khi phiên đang hoạt động
  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => {
      tickNow();
    }, 1000);
    return () => window.clearInterval(id);
  }, [running, tickNow]);

  // Phím tắt thao tác nhanh khi đứng ở tab Multi-Agent
  useEffect(() => {
    if (!activeTabId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const openModal = document.querySelector('.modal:not([hidden])');
      if (openModal) return;

      const tag = (e.target as HTMLElement | null)?.tagName || '';
      const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

      if (e.altKey && !e.ctrlKey && !e.shiftKey) {
        if (e.key === '1') {
          e.preventDefault();
          setViewMode('plan');
        } else if (e.key === '2') {
          e.preventDefault();
          setViewMode('mindmap');
        } else if (e.key === '3') {
          e.preventDefault();
          setViewMode('graph');
        } else if (e.key.toLowerCase() === 'c') {
          e.preventDefault();
          if (!running && window.FP?.openMaConfig) window.FP.openMaConfig();
        } else if (e.key.toLowerCase() === 't') {
          e.preventDefault();
          const panel = document.getElementById('termPanel');
          if (panel && !panel.hidden && window.FP?.maTermClose) {
            window.FP.maTermClose();
          } else if (window.FP?.maTermOpen) {
            window.FP.maTermOpen(activeTabId);
          }
        }
      } else if (!inInput && e.key === '?' && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        setShortcutOpen(!shortcutOpen);
      } else if (e.key === 'Escape' && shortcutOpen) {
        setShortcutOpen(false);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTabId, running, shortcutOpen, setViewMode, setShortcutOpen]);

  // Kéo giãn cột Trái ↔ Giữa
  const startDragLeftCol = (e: React.MouseEvent) => {
    e.preventDefault();
    document.body.classList.add('dragging-col');
    const onMove = (ev: MouseEvent) => {
      const box = workspaceRef.current?.getBoundingClientRect();
      if (!box) return;
      updateColLayout({ leftW: ev.clientX - box.left - 10 }, false);
    };
    const onUp = (ev: MouseEvent) => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      document.body.classList.remove('dragging-col');
      const box = workspaceRef.current?.getBoundingClientRect();
      if (box) updateColLayout({ leftW: ev.clientX - box.left - 10 }, true);
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  };

  // Kéo giãn cột Giữa ↔ Phải
  const startDragRightCol = (e: React.MouseEvent) => {
    e.preventDefault();
    document.body.classList.add('dragging-col');
    const onMove = (ev: MouseEvent) => {
      const box = workspaceRef.current?.getBoundingClientRect();
      if (!box) return;
      updateColLayout({ rightW: box.right - ev.clientX - 10 }, false);
    };
    const onUp = (ev: MouseEvent) => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      document.body.classList.remove('dragging-col');
      const box = workspaceRef.current?.getBoundingClientRect();
      if (box) updateColLayout({ rightW: box.right - ev.clientX - 10 }, true);
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  };

  // Kéo giãn chiều cao giữa Đội hình Agent (trên) và Sơ đồ kết nối (dưới)
  const startDragLeftHorizontal = (e: React.MouseEvent) => {
    e.preventDefault();
    const onMove = (ev: MouseEvent) => {
      const box = leftColRef.current?.getBoundingClientRect();
      if (!box || box.height < 200) return;
      updateColLayout({ leftTopRatio: (ev.clientY - box.top) / box.height }, false);
    };
    const onUp = (ev: MouseEvent) => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      const box = leftColRef.current?.getBoundingClientRect();
      if (box && box.height >= 200) {
        updateColLayout({ leftTopRatio: (ev.clientY - box.top) / box.height }, true);
      }
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  };

  // Đồng bộ data-mode lên #maReactRoot để nhường diện tích cho #maGraphWrap khi xem Đồ thị
  useEffect(() => {
    const rootEl = document.getElementById('maReactRoot');
    if (rootEl) rootEl.dataset.mode = viewMode;
  }, [viewMode]);

  return (
    <div
      data-ma-phase={running ? 'running' : runStatus === 'finished' ? 'finished' : 'idle'}
      className={
        viewMode === 'graph'
          ? 'ma-workbench-shell flex flex-col w-full shrink-0 text-zinc-100 font-sans'
          : 'ma-workbench-shell flex flex-col w-full h-full flex-1 min-h-0 text-zinc-100 font-sans overflow-hidden'
      }
    >
      {/* Thanh điều khiển phẳng chuẩn IDE đồng bộ toàn chiều ngang */}
      <MaTopBar />

      {/* Bố cục Bento IDE 3 cột thẳng hàng tuyệt đối theo cả cạnh trên và cạnh dưới */}
      {viewMode !== 'graph' && (
        <div
          ref={workspaceRef}
          className="flex-1 min-h-0 flex overflow-hidden p-2.5 gap-1.5"
        >
          {/* CỘT 1 (TRÁI): 2 KHỐI BENTO ĐỒNG TRỤC — ĐỘI HÌNH AGENT & SƠ ĐỒ KẾT NỐI */}
          {viewMode === 'plan' && (
            <>
              <div
                ref={leftColRef}
                style={{ width: `${Math.max(244, Math.min(350, colLayout.leftW))}px` }}
                className="shrink-0 h-full min-h-0 flex flex-col"
              >
                <div
                  style={{ height: `${Math.round(colLayout.leftTopRatio * 100)}%` }}
                  className="ma-bento-panel rounded-xl min-h-[155px] flex flex-col overflow-hidden"
                >
                  <AgentsTreePane />
                </div>

                <div
                  onMouseDown={startDragLeftHorizontal}
                  onDoubleClick={() => updateColLayout({ leftTopRatio: 0.5 }, true)}
                  title="Kéo để chỉnh tỷ lệ · Nhấp đúp để đặt lại"
                  className="ma-resize-gap-h h-2 shrink-0 cursor-row-resize flex items-center justify-center"
                >
                  <span className="ma-resize-pill-h" />
                </div>

                <div className="ma-bento-panel rounded-xl flex-1 min-h-[160px] flex flex-col overflow-hidden">
                  <AgentFlowMindMap expanded={false} />
                </div>
              </div>

              <div
                onMouseDown={startDragLeftCol}
                onDoubleClick={() => updateColLayout({ leftW: 268 }, true)}
                title="Kéo để chỉnh độ rộng cột Đội hình"
                className="ma-resize-gap-v w-1.5 shrink-0 cursor-col-resize flex items-center justify-center"
              >
                <span className="ma-resize-pill-v" />
              </div>
            </>
          )}

          {/* CỘT 2 (GIỮA): BẢNG ĐIỀU PHỐI TRUNG TÂM / SƠ ĐỒ MINDMAP MỞ RỘNG */}
          <div className="ma-bento-panel rounded-xl flex-1 min-w-[340px] h-full min-h-0 flex flex-col overflow-hidden">
            {viewMode === 'plan' ? (
              <CenterStreamAndTasks liveStage={liveStage} autoMorph={autoMorph} />
            ) : (
              <div className="flex-1 min-h-0 flex flex-col">
                <AgentFlowMindMap expanded={true} />
              </div>
            )}
          </div>

          {/* Vạch chia cột Giữa ↔ Phải */}
          <div
            onMouseDown={startDragRightCol}
            onDoubleClick={() => updateColLayout({ rightW: 304 }, true)}
            title="Kéo để chỉnh độ rộng Dòng sự kiện"
            className="ma-resize-gap-v w-1.5 shrink-0 cursor-col-resize flex items-center justify-center"
          >
            <span className="ma-resize-pill-v" />
          </div>

          {/* CỘT 3 (PHẢI): KHỐI BENTO DÒNG SỰ KIỆN ĐỒNG TRỤC */}
          <div
            style={{ width: `${Math.max(250, Math.min(395, colLayout.rightW))}px` }}
            className="ma-bento-panel rounded-xl shrink-0 h-full min-h-0 flex flex-col overflow-hidden"
          >
            <EventTimelinePane />
          </div>
        </div>
      )}
    </div>
  );
};
