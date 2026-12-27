import React from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  SlidersHorizontal,
  Terminal,
  Keyboard,
  CheckCircle2,
  AlertTriangle,
  LayoutList,
  Network,
  Share2,
  Sparkles,
  CircleDot,
} from 'lucide-react';
import { useMaStore } from '../store';
import { fmtDur, formatRunDiagnostic, RUN_LABEL } from '../labels';
import { cn } from '../utils';
import type { WorkspaceMode } from '../types';

const MODES: {
  id: WorkspaceMode;
  label: string;
  shortcut: string;
  Icon: React.FC<{ className?: string }>;
}[] = [
  { id: 'plan', label: 'Điều phối', shortcut: 'Alt+1', Icon: LayoutList },
  { id: 'mindmap', label: 'MindMap', shortcut: 'Alt+2', Icon: Network },
  { id: 'graph', label: 'Đồ thị', shortcut: 'Alt+3', Icon: Share2 },
];

export const MaTopBar: React.FC = () => {
  const activeTabId = useMaStore((s) => s.activeTabId);
  const tabState = useMaStore((s) => s.tabState);
  const remainAnchor = useMaStore((s) => s.remainAnchor);
  const nowTs = useMaStore((s) => s.nowTs);
  const viewMode = useMaStore((s) => s.viewMode);
  const setViewMode = useMaStore((s) => s.setViewMode);
  const shortcutOpen = useMaStore((s) => s.shortcutOpen);
  const setShortcutOpen = useMaStore((s) => s.setShortcutOpen);
  const autoMorph = useMaStore((s) => s.autoMorph);
  const toggleAutoMorph = useMaStore((s) => s.toggleAutoMorph);

  const run = tabState?.run;
  const running = run?.status === 'running' || run?.status === 'planning';

  const remainSec =
    remainAnchor !== null
      ? Math.max(0, remainAnchor.sec - Math.floor((nowTs - remainAnchor.ts) / 1000))
      : null;

  const maxRounds = run?.limits?.maxRounds ?? tabState?.limits?.maxRounds ?? 6;
  const round = run?.round ?? 0;
  const diag =
    run && (run.status === 'failed' || run.status === 'stopped')
      ? formatRunDiagnostic(run)
      : null;

  const handleOpenConfig = () => {
    if (window.FP?.openMaConfig) window.FP.openMaConfig();
  };

  const handleOpenTerm = () => {
    if (!activeTabId) return;
    const panel = document.getElementById('termPanel');
    if (panel && !panel.hidden && window.FP?.maTermClose) {
      window.FP.maTermClose();
    } else if (window.FP?.maTermOpen) {
      window.FP.maTermOpen(activeTabId);
    }
  };

  const handleStop = () => {
    if (window.FP?.maStop) window.FP.maStop();
  };

  return (
    <div className="ma-topbar relative flex items-center justify-between gap-3 px-3.5 h-10 shrink-0 select-none">
      {/* Trái: Trạng thái phiên & chỉ số trực tiếp */}
      <div className="flex items-center gap-2 min-w-0 flex-1">
        {running ? (
          <span className="w-2 h-2 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.85)] shrink-0" />
        ) : run?.status === 'finished' ? (
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
        ) : diag ? (
          <AlertTriangle
            className={cn(
              'w-3.5 h-3.5 shrink-0',
              diag.isTransient ? 'text-amber-400' : 'text-rose-400'
            )}
          />
        ) : !tabState?.valid ? (
          <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
        ) : (
          <CircleDot className="w-3.5 h-3.5 text-emerald-400/90 shrink-0" />
        )}

        <div className="flex items-center gap-1.5 text-[12px] truncate">
          {run ? (
            <>
              <span
                className={cn(
                  'font-semibold',
                  running
                    ? 'text-zinc-100'
                    : run.status === 'finished'
                    ? 'text-emerald-400'
                    : diag?.isTransient
                    ? 'text-amber-400'
                    : run.status === 'failed'
                    ? 'text-rose-400'
                    : 'text-zinc-300'
                )}
              >
                {diag?.isTransient
                  ? 'Tạm gián đoạn (Máy chủ bận)'
                  : RUN_LABEL[run.status] || run.status}
              </span>
              <span className="text-zinc-600">·</span>
              <span className="font-mono text-[11.2px] text-zinc-400 tabular-nums">
                Vòng {round}/{maxRounds}
              </span>
              {running && remainSec !== null && (
                <>
                  <span className="text-zinc-600">·</span>
                  <span className="font-mono text-[11px] text-zinc-400 tabular-nums">
                    {fmtDur(remainSec)}
                  </span>
                </>
              )}
            </>
          ) : tabState?.valid ? (
            <span className="text-zinc-300 font-medium">
              Sẵn sàng ·{' '}
              <span className="text-zinc-400 font-normal">
                {(tabState?.config?.agents || []).length} Agent · Tối đa {maxRounds} vòng
              </span>
            </span>
          ) : (
            <button
              type="button"
              onClick={handleOpenConfig}
              className="text-amber-400 hover:text-amber-300 bg-transparent border-0 p-0 cursor-pointer font-medium transition-colors"
            >
              Chưa gán đủ model cho đội hình — Thiết lập ngay →
            </button>
          )}
        </div>
      </div>

      {/* Giữa: Bộ chuyển chế độ Segmented chuẩn Cursor / Linear IDE */}
      <div className="ma-seg-track flex items-center gap-0.5 p-0.5 rounded-[8px] shrink-0">
        {MODES.map(({ id, label, shortcut, Icon }) => {
          const active = viewMode === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setViewMode(id)}
              title={`${label} (${shortcut})`}
              className={cn(
                'relative px-3 h-7 rounded-[6px] text-[11.8px] font-medium cursor-pointer bg-transparent border-0 transition-colors inline-flex items-center gap-1.5',
                active ? 'ma-seg-btn-active' : 'ma-seg-btn-idle'
              )}
            >
              {active && (
                <motion.span
                  layoutId="ma-bento-mode"
                  transition={{ type: 'spring', stiffness: 460, damping: 35 }}
                  className="ma-seg-pill absolute inset-0 rounded-[6px]"
                />
              )}
              <Icon className="relative z-10 w-3.5 h-3.5 shrink-0" />
              <span className="relative z-10">{label}</span>
            </button>
          );
        })}
      </div>

      {/* Phải: Cụm công cụ điều khiển phẳng gọn chuẩn IDE */}
      <div className="flex items-center justify-end gap-1.5 flex-1 shrink-0">
        <button
          type="button"
          onClick={toggleAutoMorph}
          title={
            autoMorph
              ? 'Tự biến hình đang BẬT — tự điều phối tiêu điểm theo pha chạy (bấm để tắt)'
              : 'Tự biến hình đang TẮT (bấm để bật)'
          }
          className={cn(
            'ma-morph-toggle h-7 px-2.5 rounded-[7px] text-[11.5px] font-medium cursor-pointer border transition-all inline-flex items-center gap-1.5',
            autoMorph ? 'is-on' : 'is-off'
          )}
        >
          <Sparkles className="w-3 h-3 shrink-0" />
          <span className="hidden xl:inline">Tự biến hình</span>
        </button>

        <button
          type="button"
          onClick={handleOpenTerm}
          title="Xem Nhật ký thực thi của từng Agent (Alt+T)"
          className="ma-top-util h-7 px-2.5 rounded-[7px] text-[11.5px] font-medium cursor-pointer transition-colors inline-flex items-center gap-1.5"
        >
          <Terminal className="w-3.5 h-3.5 shrink-0" />
          <span className="hidden lg:inline">Nhật ký</span>
        </button>

        <button
          type="button"
          onClick={handleOpenConfig}
          disabled={running}
          title="Cấu hình đội hình Agent, model & giới hạn (Alt+C)"
          className="ma-top-util h-7 px-2.5 rounded-[7px] text-[11.5px] font-medium disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors inline-flex items-center gap-1.5"
        >
          <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
          <span>Cấu hình</span>
        </button>

        <button
          type="button"
          onClick={() => setShortcutOpen(!shortcutOpen)}
          title="Phím tắt nhanh (?)"
          className={cn(
            'ma-top-util w-7 h-7 rounded-[7px] cursor-pointer transition-colors inline-flex items-center justify-center',
            shortcutOpen && 'is-active'
          )}
        >
          <Keyboard className="w-3.5 h-3.5" />
        </button>

        {running && viewMode !== 'plan' && (
          <button
            type="button"
            onClick={handleStop}
            title="Dừng phiên đang chạy"
            className="ma-ide-stop-btn inline-flex items-center gap-1.5 h-7 pl-1.5 pr-2.5 rounded-[8px] text-[11.5px] font-semibold cursor-pointer"
          >
            <span className="ma-stop-key !w-4 !h-4 !rounded-[4.5px]" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="8" height="8" fill="currentColor">
                <rect x="4" y="4" width="16" height="16" rx="3.4" />
              </svg>
            </span>
            <span>Dừng</span>
          </button>
        )}
      </div>

      {/* Bảng tra cứu nhanh phím tắt */}
      <AnimatePresence>
        {shortcutOpen && (
          <motion.div
            initial={{ opacity: 0, y: -5, scale: 0.985 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -5, scale: 0.985 }}
            transition={{ duration: 0.13 }}
            className="ma-bento-panel absolute right-3.5 top-11 z-50 w-72 rounded-xl p-3.5 text-[12px] shadow-2xl"
          >
            <div className="flex items-center justify-between pb-2 mb-2 border-b border-white/[0.07]">
              <span className="font-semibold text-zinc-100">Phím tắt Multi-Agent</span>
              <button
                type="button"
                onClick={() => setShortcutOpen(false)}
                className="text-zinc-400 hover:text-zinc-100 bg-transparent border-0 cursor-pointer text-sm leading-none"
              >
                ×
              </button>
            </div>
            <div className="space-y-1.5 text-zinc-300">
              {[
                ['Enter', 'Giao nhiệm vụ & Chạy'],
                ['Shift + Enter', 'Xuống dòng trong ô nhập'],
                ['Alt + 1 / 2 / 3', 'Điều phối / MindMap / Đồ thị'],
                ['Alt + C', 'Mở hộp thoại Cấu hình'],
                ['Alt + T', 'Bật / tắt khung Nhật ký'],
                ['Nhấp đúp Agent', 'Xem Nhật ký Agent đó'],
                ['Nhấp đúp vạch chia', 'Đặt lại độ rộng mặc định'],
              ].map(([k, desc]) => (
                <div key={k} className="flex items-center justify-between gap-2">
                  <span className="text-zinc-400">{desc}</span>
                  <kbd className="px-1.5 py-0.5 rounded bg-white/[0.06] border border-white/[0.1] font-mono text-[10.5px] text-zinc-200 shrink-0">
                    {k}
                  </kbd>
                </div>
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
