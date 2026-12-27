import React, { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { ArrowDown, Crown, Code2, ShieldCheck, Cpu, ChevronRight, Activity } from 'lucide-react';
import { useMaStore } from '../store';
import {
  agentNameOf,
  describeEvent,
  eventLabelOf,
  fmtDur,
  IMPORTANT_HIDDEN,
} from '../labels';
import { cn } from '../utils';
import type { EventFilterMode, MaEvent } from '../types';

type RoleKind = 'leader' | 'worker' | 'tester' | 'system';
type RoleFilter = 'all' | 'leader' | 'worker' | 'tester';

const ROLE_UI: Record<
  RoleKind,
  { tag: string; pillCls: string; dotCls: string; Icon: React.FC<{ className?: string }> }
> = {
  leader: {
    tag: 'LEADER',
    pillCls: 'ma-role-pill-leader',
    dotCls: 'ma-trace-dot-leader',
    Icon: Crown,
  },
  worker: {
    tag: 'WORKER',
    pillCls: 'ma-role-pill-worker',
    dotCls: 'ma-trace-dot-worker',
    Icon: Code2,
  },
  tester: {
    tag: 'TESTER',
    pillCls: 'ma-role-pill-tester',
    dotCls: 'ma-trace-dot-tester',
    Icon: ShieldCheck,
  },
  system: {
    tag: 'HỆ THỐNG',
    pillCls: 'ma-role-pill-system',
    dotCls: 'ma-trace-dot-system',
    Icon: Cpu,
  },
};

export const EventTimelinePane: React.FC = () => {
  const tabState = useMaStore((s) => s.tabState);
  const eventFilter = useMaStore((s) => s.eventFilter);
  const setEventFilter = useMaStore((s) => s.setEventFilter);
  const expandedEvents = useMaStore((s) => s.expandedEvents);
  const toggleEventExpand = useMaStore((s) => s.toggleEventExpand);
  const nowTs = useMaStore((s) => s.nowTs);

  const listRef = useRef<HTMLDivElement | null>(null);
  const [pinnedBottom, setPinnedBottom] = useState(true);
  const [roleFilter, setRoleFilter] = useState<RoleFilter>('all');

  const run = tabState?.run;
  const allEvents = run?.events || [];
  const agents = tabState?.config?.agents || [];

  const classifyEvent = (e: MaEvent): { role: RoleKind; name: string } => {
    if (e.agentId) {
      const ag = agents.find((a) => a.id === e.agentId);
      const aName = agentNameOf(tabState, e.agentId) || ag?.name || e.agentId;
      if (ag?.role === 'leader') return { role: 'leader', name: aName };
      if (ag?.role === 'tester') return { role: 'tester', name: aName };
      if (ag?.role === 'worker') return { role: 'worker', name: aName };
    }
    if (e.type === 'plan' || e.type === 'decision') return { role: 'leader', name: 'Leader' };
    if (e.type === 'verdict' || e.type === 'test_start' || e.type === 'test_done') {
      return { role: 'tester', name: 'Tester' };
    }
    if (e.taskId && (e.type === 'task_start' || e.type === 'task_done' || e.type === 'task_queued')) {
      return { role: 'worker', name: e.taskId };
    }
    return { role: 'system', name: 'Hệ thống' };
  };

  const baseEvents = useMemo(
    () =>
      eventFilter === 'all'
        ? allEvents
        : allEvents.filter((e) => !IMPORTANT_HIDDEN.has(e.type)),
    [allEvents, eventFilter]
  );

  const roleCounts = useMemo(() => {
    const c = { all: baseEvents.length, leader: 0, worker: 0, tester: 0 };
    for (const e of baseEvents) {
      const r = classifyEvent(e).role;
      if (r === 'leader') c.leader++;
      else if (r === 'worker') c.worker++;
      else if (r === 'tester') c.tester++;
    }
    return c;
  }, [baseEvents, agents]);

  const visibleEvents = useMemo(() => {
    if (roleFilter === 'all') return baseEvents;
    return baseEvents.filter((e) => classifyEvent(e).role === roleFilter);
  }, [baseEvents, roleFilter, agents]);

  const liveProgress = run?.progress || [];

  useEffect(() => {
    const el = listRef.current;
    if (!el || !pinnedBottom) return;
    el.scrollTop = el.scrollHeight;
  }, [visibleEvents.length, liveProgress.length, pinnedBottom]);

  const handleScroll = () => {
    const el = listRef.current;
    if (!el) return;
    setPinnedBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 56);
  };

  const scrollToBottom = () => {
    const el = listRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    setPinnedBottom(true);
  };

  const isIdleEmpty = !liveProgress.length && !visibleEvents.length;

  return (
    <div className="flex flex-col h-full min-h-0 bg-transparent relative select-none">
      {/* Header phẳng chuẩn Bento IDE cao đúng 38px đồng trục với cột Trái & Giữa */}
      <div className="ma-bento-head flex items-center justify-between gap-2 px-3 h-[38px] shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="ma-bento-title text-[12.5px] font-semibold tracking-tight truncate">
            Dòng sự kiện
          </span>
          {allEvents.length > 0 && (
            <span className="ma-count-pill px-1.5 py-0.5 rounded-[5px] font-mono text-[10.5px] font-semibold tabular-nums">
              {visibleEvents.length}
            </span>
          )}
        </div>

        <div className="ma-seg-track flex items-center gap-0.5 p-0.5 rounded-[6px] shrink-0">
          {(
            [
              { id: 'important', label: 'Quan trọng' },
              { id: 'all', label: 'Tất cả' },
            ] as { id: EventFilterMode; label: string }[]
          ).map((f) => {
            const active = eventFilter === f.id;
            return (
              <button
                key={f.id}
                type="button"
                onClick={() => setEventFilter(f.id)}
                className={cn(
                  'px-2 h-[22px] rounded-[4px] text-[10.8px] font-medium border-0 cursor-pointer transition-all',
                  active ? 'ma-seg-pill ma-seg-btn-active font-semibold' : 'ma-seg-btn-idle bg-transparent'
                )}
              >
                {f.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Thanh lọc nhanh theo vai trò khi đã có sự kiện */}
      {baseEvents.length > 0 && (
        <div className="flex items-center gap-1 px-2.5 py-1.5 border-b border-white/[0.05] shrink-0 flex-wrap">
          {(
            [
              { id: 'all', label: 'Tất cả', dot: 'bg-zinc-400', cnt: roleCounts.all },
              { id: 'leader', label: 'Leader', dot: 'bg-violet-400', cnt: roleCounts.leader },
              { id: 'worker', label: 'Worker', dot: 'bg-sky-400', cnt: roleCounts.worker },
              { id: 'tester', label: 'Tester', dot: 'bg-emerald-400', cnt: roleCounts.tester },
            ] as { id: RoleFilter; label: string; dot: string; cnt: number }[]
          ).map((rf) => {
            if (rf.id !== 'all' && !rf.cnt) return null;
            const active = roleFilter === rf.id;
            return (
              <button
                key={rf.id}
                type="button"
                onClick={() => setRoleFilter(active && rf.id !== 'all' ? 'all' : rf.id)}
                className={cn(
                  'ma-role-filter-chip inline-flex items-center gap-1.5 px-2 py-0.5 rounded-[5px] text-[10.8px] font-medium border cursor-pointer transition-colors',
                  active ? 'is-active' : 'is-idle'
                )}
              >
                <span className={cn('w-1.5 h-1.5 rounded-full shrink-0', rf.dot)} />
                <span>{rf.label}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Thân Timeline hoặc Trạng thái chờ gọn sắc nét chuẩn IDE */}
      <div
        ref={listRef}
        onScroll={handleScroll}
        className="flex-1 min-h-0 overflow-y-auto p-2.5 ma-scroll flex flex-col"
      >
        {isIdleEmpty ? (
          <div className="flex-1 flex flex-col justify-between gap-4 py-1">
            <div className="ma-sub-box rounded-[10px] p-3.5 text-center space-y-1.5">
              <div className="w-8 h-8 rounded-[8px] mx-auto bg-indigo-500/10 border border-indigo-400/25 flex items-center justify-center text-indigo-400">
                <Activity className="w-4 h-4" />
              </div>
              <div className="text-[12.2px] font-semibold text-zinc-200">
                Nhật ký điều phối trực tiếp
              </div>
              <div className="text-[11.2px] text-zinc-400 leading-relaxed">
                Mọi quyết định của Leader, tiến trình gọi công cụ của Worker và kết luận PASS/FAIL của Tester sẽ ghi nhận theo thời gian thực tại đây.
              </div>
            </div>

            <div className="ma-sub-box rounded-[10px] p-3 space-y-2.5">
              <div className="text-[10.5px] font-semibold uppercase tracking-wider text-zinc-400">
                Chu trình kiểm soát chất lượng
              </div>

              {[
                {
                  tag: 'LEADER',
                  pillCls: 'ma-role-pill-leader',
                  text: 'Phân tích yêu cầu, chia nhỏ công việc & tổng hợp kết quả cuối',
                },
                {
                  tag: 'WORKER',
                  pillCls: 'ma-role-pill-worker',
                  text: 'Đọc mã nguồn, chỉnh sửa file & chạy lệnh trong phạm vi được giao',
                },
                {
                  tag: 'TESTER',
                  pillCls: 'ma-role-pill-tester',
                  text: 'Đối chiếu độc lập đầu ra và trả phán quyết PASS / FAIL',
                },
              ].map((row) => (
                <div key={row.tag} className="space-y-1">
                  <span className={cn('ma-role-pill', row.pillCls)}>{row.tag}</span>
                  <div className="text-[11.3px] text-zinc-400 leading-snug">{row.text}</div>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="space-y-2.5">
            {liveProgress.length > 0 && (
              <div className="space-y-2">
                {liveProgress.map((p, idx) => {
                  const base = Number(p.elapsedSec) || 0;
                  const anchor = Number(p.ts) || nowTs;
                  const sec = base + Math.max(0, Math.floor((nowTs - anchor) / 1000));
                  const ag = agents.find((a) => a.id === p.agentId);
                  const role: RoleKind =
                    ag?.role === 'leader' || !p.taskId
                      ? 'leader'
                      : ag?.role === 'tester'
                      ? 'tester'
                      : 'worker';
                  const ui = ROLE_UI[role];
                  const Icon = ui.Icon;
                  const who =
                    agentNameOf(tabState, p.agentId) || (role === 'leader' ? 'Leader' : 'Worker');
                  const msg =
                    role === 'leader'
                      ? 'Đang phân tích ngữ cảnh & chờ phản hồi model…'
                      : `${p.taskId} đang thực thi${p.idleSec ? ` · chờ ${p.idleSec}s` : ''}${
                          p.extendedCount ? ` · gia hạn ${p.extendedCount}` : ''
                        }`;

                  return (
                    <div
                      key={`live-${p.agentId}-${p.taskId || idx}`}
                      className="ma-trace-live rounded-[10px] px-3 py-2.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className={cn('ma-role-pill', ui.pillCls)}>
                            <Icon className="w-2.5 h-2.5" />
                            <span>{ui.tag}</span>
                          </span>
                          <span className="text-[12px] font-semibold text-zinc-100 truncate">
                            {who}
                          </span>
                        </div>
                        <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-[5px] bg-emerald-500/10 border border-emerald-500/25 font-mono text-[10.5px] font-semibold text-emerald-400 tabular-nums shrink-0">
                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                          {fmtDur(sec)}
                        </span>
                      </div>
                      <div className="mt-1.5 text-[11.5px] text-zinc-300 leading-relaxed">
                        {msg}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {visibleEvents.length > 0 && (
              <div className="relative pl-4 space-y-1.5">
                <span
                  aria-hidden="true"
                  className="absolute left-[5px] top-2 bottom-2 w-px bg-white/[0.08]"
                />

                {visibleEvents.slice(-140).map((e, idx) => {
                  const evKey = `${e.ts}-${e.type}-${idx}`;
                  const isOpen = !!expandedEvents[evKey];
                  const timeStr = new Date(e.ts).toLocaleTimeString('vi-VN', { hour12: false });
                  const { role, name } = classifyEvent(e);
                  const ui = ROLE_UI[role];
                  const Icon = ui.Icon;
                  const title = eventLabelOf(e.type);
                  const detail = describeEvent(e);
                  const isErr = e.type === 'agent_error' || e.type === 'limit_hit';

                  return (
                    <motion.div
                      key={evKey}
                      initial={{ opacity: 0, y: 3 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.13 }}
                      onClick={() => detail && toggleEventExpand(evKey)}
                      title={detail ? 'Bấm để mở rộng / thu gọn chi tiết' : undefined}
                      className={cn(
                        'ma-timeline-item relative rounded-[8px] px-2.5 py-2 border transition-colors',
                        detail && 'cursor-pointer',
                        isErr ? 'is-error' : 'is-normal'
                      )}
                    >
                      <span
                        aria-hidden="true"
                        className={cn(
                          'absolute -left-[14px] top-[12px] w-[7px] h-[7px] rounded-full',
                          isErr ? 'ma-trace-dot-error' : ui.dotCls
                        )}
                      />

                      <div className="flex items-center justify-between gap-1.5">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className={cn('ma-role-pill', ui.pillCls)}>
                            <Icon className="w-2.5 h-2.5" />
                            <span>{role === 'system' ? 'HỆ THỐNG' : name}</span>
                          </span>
                          <span
                            className={cn(
                              'text-[11.8px] font-semibold truncate',
                              isErr ? 'text-rose-300' : 'text-zinc-100'
                            )}
                          >
                            {title}
                          </span>
                        </div>

                        <span className="font-mono text-[10px] text-zinc-500 tabular-nums shrink-0">
                          {timeStr}
                        </span>
                      </div>

                      {detail && (
                        <div className="mt-1 flex items-start gap-1 text-[11.2px] text-zinc-400">
                          <ChevronRight
                            className={cn(
                              'w-3 h-3 shrink-0 mt-0.5 text-zinc-500 transition-transform duration-150',
                              isOpen && 'rotate-90 text-zinc-300'
                            )}
                          />
                          <div
                            className={cn(
                              'min-w-0 flex-1 leading-relaxed break-words',
                              !isOpen && 'line-clamp-2'
                            )}
                          >
                            {detail}
                          </div>
                        </div>
                      )}
                    </motion.div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {!pinnedBottom && visibleEvents.length > 4 && (
        <button
          type="button"
          onClick={scrollToBottom}
          className="ma-bento-panel absolute bottom-3 right-3 inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium text-zinc-200 shadow-lg cursor-pointer"
        >
          <ArrowDown className="w-3 h-3" />
          <span>Mới nhất</span>
        </button>
      )}
    </div>
  );
};
