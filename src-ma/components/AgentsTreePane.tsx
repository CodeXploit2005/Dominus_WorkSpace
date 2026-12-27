import React from 'react';
import { motion } from 'motion/react';
import { Terminal, Plus, Crown, Code2, ShieldCheck, ShieldAlert } from 'lucide-react';
import { useMaStore } from '../store';
import { ROLE_LABEL } from '../labels';
import { cn } from '../utils';
import type { MaAgentConfig, MaTabState } from '../types';

function getAgentBusyTask(st: MaTabState | null, agentId: string): string {
  const tasks = st?.run?.tasks || [];
  const hit = tasks.find((t) => t.status === 'running' && t.agentId === agentId);
  return hit ? hit.id : '';
}

function isRunActive(st: MaTabState | null): boolean {
  const s = st?.run?.status;
  return s === 'running' || s === 'planning';
}

const ROLE_META: Record<
  string,
  {
    tag: string;
    desc: string;
    cardCls: string;
    iconBoxCls: string;
    pillCls: string;
  }
> = {
  leader: {
    tag: 'LEADER',
    desc: 'Điều phối & lập kế hoạch',
    cardCls: 'ma-role-card-leader',
    iconBoxCls: 'ma-ico-box-leader',
    pillCls: 'ma-role-pill-leader',
  },
  worker: {
    tag: 'WORKER',
    desc: 'Viết mã & chạy công cụ',
    cardCls: 'ma-role-card-worker',
    iconBoxCls: 'ma-ico-box-worker',
    pillCls: 'ma-role-pill-worker',
  },
  tester: {
    tag: 'TESTER',
    desc: 'Kiểm định độc lập',
    cardCls: 'ma-role-card-tester',
    iconBoxCls: 'ma-ico-box-tester',
    pillCls: 'ma-role-pill-tester',
  },
};

export const AgentsTreePane: React.FC = () => {
  const tabState = useMaStore((s) => s.tabState);
  const selectedAgentId = useMaStore((s) => s.selectedAgentId);
  const selectAgent = useMaStore((s) => s.selectAgent);

  const agents = tabState?.config?.agents || [];
  const running = isRunActive(tabState);
  const leadInfo = tabState?.run?.leader || null;

  const openConfig = () => {
    if (window.FP?.openMaConfig) window.FP.openMaConfig();
  };

  const openAgentTerminal = (e: React.MouseEvent, agentId: string) => {
    e.stopPropagation();
    if (window.FP?.maTermPickAgent) {
      window.FP.maTermPickAgent(agentId);
    }
  };

  const RoleIcon = ({ role }: { role: string }) => {
    if (role === 'leader') return <Crown className="w-3.5 h-3.5 shrink-0" />;
    if (role === 'tester') return <ShieldCheck className="w-3.5 h-3.5 shrink-0" />;
    return <Code2 className="w-3.5 h-3.5 shrink-0" />;
  };

  const renderAgentRow = (a: MaAgentConfig) => {
    const isSelected = selectedAgentId === a.id;
    const busyTask = getAgentBusyTask(tabState, a.id);
    const isActiveLeader =
      a.role === 'leader' &&
      (leadInfo ? (leadInfo.onBackup ? !!a.backup : !a.backup) : !a.backup);
    const isWorking = running && (!!busyTask || (a.role === 'leader' && isActiveLeader));
    const meta = ROLE_META[a.role] || ROLE_META.worker;
    const shortModel = a.model ? a.model.split('/').pop() || a.model : '';
    const responseStyle = tabState?.responseStyles?.[a.id];

    return (
      <motion.div
        key={a.id}
        layout="position"
        initial={{ opacity: 0, y: 3 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.14 }}
        onClick={() => selectAgent(isSelected ? null : a.id)}
        onDoubleClick={(e) => openAgentTerminal(e, a.id)}
        title={
          a.model
            ? `${a.name || ROLE_LABEL[a.role]} · ${a.model}\nBấm để chọn · Nhấp đúp mở Nhật ký`
            : `${a.name || ROLE_LABEL[a.role]} · Chưa gán model`
        }
        className={cn(
          'ma-role-card group flex items-center gap-2.5 pl-3 pr-2.5 py-2 rounded-[10px] cursor-pointer transition-all duration-150',
          meta.cardCls,
          isWorking && 'ma-agent-working',
          isSelected && 'ma-role-card-selected'
        )}
      >
        {/* Ô biểu tượng vuông bo góc sắc nét chuẩn IDE */}
        <span
          className={cn(
            'w-7 h-7 rounded-[7px] border flex items-center justify-center shrink-0',
            meta.iconBoxCls
          )}
        >
          <RoleIcon role={a.role} />
        </span>

        {/* Thông tin tên, vai trò & model */}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="text-[12.5px] font-semibold text-zinc-100 truncate leading-tight">
              {a.name || ROLE_LABEL[a.role] || a.id}
            </span>
            <span className={cn('ma-role-pill', meta.pillCls)}>
              {a.backup ? 'BACKUP' : meta.tag}
            </span>
          </div>

          <div className="mt-0.5 flex items-center min-w-0">
            {isWorking ? (
              <span className="text-[11px] font-medium text-emerald-400 truncate">
                {a.role === 'leader'
                  ? tabState?.run?.status === 'planning'
                    ? 'Đang lập kế hoạch…'
                    : 'Đang điều phối…'
                  : `Đang thực thi ${busyTask}`}
              </span>
            ) : shortModel ? (
              <span className="font-mono text-[10.8px] text-zinc-400 truncate">
                {shortModel}
              </span>
            ) : (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  openConfig();
                }}
                className="text-[11px] font-medium text-amber-400 hover:underline bg-transparent border-0 p-0 cursor-pointer truncate"
              >
                Chưa gán model →
              </button>
            )}
          </div>
          {responseStyle && <div className="text-[10.5px] text-ma-accent-text truncate" title={responseStyle}>
            Phong cách · {responseStyle}
          </div>}
        </div>

        {/* Nút Nhật ký + chấm trạng thái */}
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={(e) => openAgentTerminal(e, a.id)}
            title="Mở Nhật ký thực thi của Agent này"
            className="opacity-0 group-hover:opacity-100 p-1 rounded-[6px] text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.08] bg-transparent border-0 cursor-pointer transition-opacity"
          >
            <Terminal className="w-3.5 h-3.5" />
          </button>

          {!a.model ? (
            <span
              className="w-2 h-2 rounded-full bg-amber-400/90"
              title="Chưa gán model"
            />
          ) : isWorking ? (
            <span className="w-2 h-2 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)] animate-pulse" />
          ) : (
            <span
              className="w-2 h-2 rounded-full bg-emerald-500/80"
              title={`Sẵn sàng · ${shortModel}`}
            />
          )}
        </div>
      </motion.div>
    );
  };

  return (
    <div className="flex flex-col h-full min-h-0 select-none">
      {/* Header phẳng chuẩn Bento IDE cao đúng 38px đồng trục với cột Giữa và Phải */}
      <div className="ma-bento-head flex items-center justify-between px-3 h-[38px] shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="ma-bento-title text-[12.5px] font-semibold tracking-tight truncate">
            Đội hình Agent
          </span>
          <span className="ma-count-pill px-1.5 py-0.5 rounded-[5px] font-mono text-[10.5px] font-semibold tabular-nums">
            {agents.length}
          </span>
        </div>

        <button
          type="button"
          onClick={openConfig}
          disabled={running}
          title="Thêm hoặc cấu hình Agent & Model (Alt+C)"
          className="ma-head-action inline-flex items-center gap-1 h-6 px-2 rounded-[6px] text-[11px] font-medium disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors"
        >
          <Plus className="w-3 h-3" />
          <span>Thiết lập</span>
        </button>
      </div>

      {/* Danh sách thẻ Agent cấu trúc phẳng, gọn, sắc nét */}
      <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-1.5 ma-scroll">
        {!agents.length ? (
          <div className="flex flex-col items-center justify-center h-full text-center px-3 py-5 gap-2">
            <ShieldAlert className="w-5 h-5 text-zinc-500" />
            <div className="text-[11.8px] text-zinc-400">Chưa có Agent nào trong đội hình.</div>
            <button
              type="button"
              onClick={openConfig}
              className="ma-head-action px-3 py-1 rounded-[7px] text-[11.5px] font-medium cursor-pointer"
            >
              Khởi tạo đội hình
            </button>
          </div>
        ) : (
          agents.map(renderAgentRow)
        )}
      </div>
    </div>
  );
};
