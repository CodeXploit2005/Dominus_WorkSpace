import React, { useEffect, useMemo, useState } from 'react';
import {
  ReactFlow,
  Background,
  Handle,
  Position,
  EdgeLabelRenderer,
  getBezierPath,
  useNodesState,
  useEdgesState,
  ReactFlowProvider,
  useReactFlow,
  BackgroundVariant,
  type Node,
  type Edge,
  type NodeProps,
  type EdgeProps,
} from '@xyflow/react';
import {
  RotateCcw,
  Sparkles,
  Maximize2,
  Terminal,
  Crown,
  Code2,
  ShieldCheck,
} from 'lucide-react';
import { useMaStore } from '../store';
import { ROLE_LABEL } from '../labels';
import { cn } from '../utils';
import type { CommSignal, MaAgentConfig, MaTabState } from '../types';

interface AgentNodeData extends Record<string, unknown> {
  code: string;
  name: string;
  role: string;
  model: string;
  thinking: string;
  statusText: string;
  tone: 'emerald' | 'amber' | 'rose' | 'indigo' | 'slate';
  isWorking: boolean;
  isRoot: boolean;
  selected: boolean;
  expanded: boolean;
  vertical: boolean;
  agentId: string;
}

interface SignalEdgeData extends Record<string, unknown> {
  active: boolean;
  runRunning: boolean;
  targetRole: string;
  edgeIndex: number;
  flowTextEnabled: boolean;
  signal?: CommSignal;
  activeTaskLabel?: string;
  compact: boolean;
}

const RoleMiniIcon: React.FC<{ role: string; className?: string }> = ({ role, className }) => {
  if (role === 'leader') return <Crown className={cn('w-3 h-3 ma-ri-leader', className)} />;
  if (role === 'tester') return <ShieldCheck className={cn('w-3 h-3 ma-ri-tester', className)} />;
  return <Code2 className={cn('w-3 h-3 ma-ri-worker', className)} />;
};

const AgentCardNode: React.FC<NodeProps<Node<AgentNodeData>>> = ({ data }) => {
  const dotMap: Record<AgentNodeData['tone'], string> = {
    emerald: 'bg-emerald-500 shadow-[0_0_9px_rgba(16,185,129,0.9)]',
    amber: 'bg-amber-500 shadow-[0_0_8px_rgba(245,158,11,0.8)]',
    rose: 'bg-rose-500 shadow-[0_0_8px_rgba(244,63,94,0.85)]',
    indigo: 'bg-indigo-500 shadow-[0_0_9px_rgba(99,102,241,0.9)]',
    slate: 'bg-sky-500 shadow-[0_0_7px_rgba(14,165,233,0.65)]',
  };

  const roleBadgeClass =
    data.role === 'leader'
      ? 'ma-role-pill ma-role-pill-leader'
      : data.role === 'tester'
      ? 'ma-role-pill ma-role-pill-tester'
      : 'ma-role-pill ma-role-pill-worker';

  const sonarColor =
    data.tone === 'emerald'
      ? 'bg-emerald-400/65'
      : data.tone === 'amber'
      ? 'bg-amber-400/55'
      : data.tone === 'rose'
      ? 'bg-rose-400/60'
      : 'bg-indigo-400/60';

  const targetPos = data.vertical ? Position.Top : Position.Left;
  const sourcePos = data.vertical ? Position.Bottom : Position.Right;

  const openTerm = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (window.FP?.maTermPickAgent) {
      window.FP.maTermPickAgent(data.agentId);
    }
  };

  if (!data.expanded) {
    // Chế độ gọn ở góc dưới cột trái: Thẻ huy hiệu phẳng sắc nét chuẩn IDE, cổng ẩn khít viền không bị 2 chấm chồng nhau
    const badgeRoleCls =
      data.role === 'leader'
        ? 'ma-cbadge-leader'
        : data.role === 'tester'
        ? 'ma-cbadge-tester'
        : 'ma-cbadge-worker';
    return (
      <div
        className={cn(
          'ma-compact-badge relative inline-flex items-center gap-1.5 px-2.5 h-[30px] rounded-[8px] select-none transition-transform duration-150 hover:scale-[1.03]',
          badgeRoleCls,
          data.isWorking && 'ma-cbadge-working',
          data.selected && 'ring-1 ring-indigo-400'
        )}
      >
        <Handle
          type="target"
          position={targetPos}
          className="!w-1.5 !h-1.5 !min-w-0 !min-h-0 !border-0 !bg-transparent !opacity-0 !pointer-events-none"
        />
        <RoleMiniIcon role={data.role} className="w-3.5 h-3.5 shrink-0" />
        <span className="ma-node-caption text-[11.3px] font-semibold truncate max-w-[92px]">
          {data.name}
        </span>
        <span className={cn('w-1.5 h-1.5 rounded-full shrink-0 ml-0.5', dotMap[data.tone])} />
        <Handle
          type="source"
          position={sourcePos}
          className="!w-1.5 !h-1.5 !min-w-0 !min-h-0 !border-0 !bg-transparent !opacity-0 !pointer-events-none"
        />
      </div>
    );
  }

  // Chế độ MindMap mở rộng toàn màn: thẻ Galaxy Aurora sắc nét trên cả Dark & Light Mode
  return (
    <div
      className={cn(
        'ma-mind-node ma-mind-node-full relative min-w-[214px] max-w-[246px] rounded-2xl px-3.5 py-3 select-none transition-all duration-200',
        data.isWorking ? 'ma-node-aurora' : 'ma-node-galaxy',
        data.selected && 'ma-node-selected scale-[1.02]'
      )}
    >
      <Handle
        type="target"
        position={targetPos}
        className={cn(
          'ma-galaxy-handle ma-galaxy-handle-lg ma-galaxy-handle-target',
          data.isRoot && '!opacity-0 !pointer-events-none'
        )}
      />
      <div className="flex items-center justify-between gap-2">
        <span className={cn(roleBadgeClass, 'font-mono !text-[10.5px] !py-0.5 !px-2')}>
          <RoleMiniIcon role={data.role} className="w-3 h-3" />
          {data.code}
        </span>
        <span className="ma-node-role-txt text-[10px] uppercase tracking-[0.08em] font-semibold">
          {ROLE_LABEL[data.role] || data.role}
        </span>
        <button
          type="button"
          onClick={openTerm}
          title="Mở Terminal của Agent này"
          className="ma-node-term-btn ml-auto p-1 rounded-md bg-transparent border-0 cursor-pointer transition-colors"
        >
          <Terminal className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="ma-node-title mt-2 text-[14px] font-bold tracking-[-0.01em] truncate">
        {data.name}
      </div>
      <div className="ma-node-meta mt-0.5 font-mono text-[11px] truncate" title={data.model}>
        {data.model || 'chưa chọn model'} · {data.thinking}
      </div>

      <div className="ma-node-foot mt-2.5 pt-2 flex items-center gap-2">
        <span className="relative flex w-2 h-2 shrink-0">
          {(data.isWorking || data.tone === 'emerald') && (
            <span className={cn('ma-sonar-ring', sonarColor)} />
          )}
          <span className={cn('relative inline-flex rounded-full w-2 h-2', dotMap[data.tone])} />
        </span>
        <span className="ma-node-status text-[11.5px] font-semibold truncate">{data.statusText}</span>
      </div>

      <Handle
        type="source"
        position={sourcePos}
        className={cn(
          'ma-galaxy-handle ma-galaxy-handle-lg ma-galaxy-handle-source',
          !data.isRoot && '!opacity-0 !pointer-events-none'
        )}
      />
    </div>
  );
};

// Dải phổ màu Ngân Hà / Aurora liên tục chuyển sắc (tách riêng Dark tinh vân phát sáng & Light đá quý đậm sắc)
const GALAXY_DARK = ['#38bdf8', '#6366f1', '#a855f7', '#ec4899', '#f59e0b', '#10b981'];
const GALAXY_LIGHT = ['#0284c7', '#4338ca', '#7c3aed', '#db2777', '#ea580c', '#059669'];

function cyclePalette(palette: string[], shift: number): string {
  const n = palette.length;
  const arr: string[] = [];
  for (let i = 0; i <= n; i++) {
    arr.push(palette[((i + shift) % n + n) % n]);
  }
  return arr.join(';');
}

const SignalAnimatedEdge: React.FC<EdgeProps<Edge<SignalEdgeData>>> = ({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
}) => {
  // Đường cong Bezier mượt mà như dải lụa Ngân Hà
  const [edgePath, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
    curvature: data?.compact ? 0.44 : 0.38,
  });

  const isActive = !!data?.active || !!data?.signal;
  const showFlow = data?.flowTextEnabled !== false;
  const sig = data?.signal;
  const runRunning = !!data?.runRunning;
  const liveLabel = sig?.label || (isActive && showFlow ? data?.activeTaskLabel : '');
  const idx = Number(data?.edgeIndex) || 0;
  const compact = !!data?.compact;

  const isLight =
    data?.isLight !== undefined
      ? Boolean(data.isLight)
      : typeof document !== 'undefined' &&
        document.documentElement.dataset.theme === 'light';

  // Bảng màu dải Ngân Hà riêng cho Dark Mode và Light Mode (Light dùng sắc đá quý đậm không bao giờ mờ nhạt)
  const palette = isLight ? GALAXY_LIGHT : GALAXY_DARK;
  const phase = idx * 2;
  const morphDur = isActive ? '3.4s' : '6.4s';

  const stop0 = cyclePalette(palette, phase);
  const stop1 = cyclePalette(palette, phase + 1);
  const stop2 = cyclePalette(palette, phase + 2);
  const stop3 = cyclePalette(palette, phase + 3);
  const stop4 = cyclePalette(palette, phase + 4);
  const cometColors = cyclePalette(palette, phase + 2);
  const cometColorsAlt = cyclePalette(palette, phase + 5);

  let pillToneCls = 'ma-edge-pill-indigo';
  let pillDot = 'bg-indigo-500 shadow-[0_0_6px_#6366f1]';

  if (sig?.tone === 'rose') {
    pillToneCls = 'ma-edge-pill-rose';
    pillDot = 'bg-rose-500 shadow-[0_0_6px_#f43f5e]';
  } else if (sig?.tone === 'amber') {
    pillToneCls = 'ma-edge-pill-amber';
    pillDot = 'bg-amber-500 shadow-[0_0_6px_#f59e0b]';
  } else if (sig?.tone === 'emerald') {
    pillToneCls = 'ma-edge-pill-emerald';
    pillDot = 'bg-emerald-500 shadow-[0_0_6px_#10b981]';
  }

  const safeId = id.replace(/[^a-zA-Z0-9_-]/g, '_');
  const galaxyGradId = `ma-galaxy-${safeId}`;
  const starGradId = `ma-star-${safeId}`;
  const glowFilterId = `ma-gblur-${safeId}`;

  // Độ trễ âm để sao chổi và bụi sao lướt ngay trên quỹ đạo từ khung hình đầu tiên
  const cometDurNum = isActive ? 1.55 : 3.4;
  const cometDur = `${cometDurNum}s`;
  const leadBegin = `-${((idx * 0.95 + 0.4) % cometDurNum).toFixed(2)}s`;
  const tail1Begin = `-${((idx * 0.95 + 0.28) % cometDurNum).toFixed(2)}s`;
  const tail2Begin = `-${((idx * 0.95 + 0.16) % cometDurNum).toFixed(2)}s`;
  const twinBegin = `-${((idx * 0.95 + 0.4 + cometDurNum * 0.5) % cometDurNum).toFixed(2)}s`;

  return (
    <>
      <defs>
        {/* Bộ lọc tinh vân mềm cho hào quang Dải Ngân Hà */}
        <filter id={glowFilterId} x="-35%" y="-35%" width="170%" height="170%">
          <feGaussianBlur stdDeviation={compact ? 2.4 : 3.6} result="blur" />
        </filter>

        {/* Gradient Dải Ngân Hà 5 điểm tự chuyển sắc liên tục (xanh → chàm → tím → hồng → vàng → lục) */}
        <linearGradient
          id={galaxyGradId}
          gradientUnits="userSpaceOnUse"
          x1={sourceX}
          y1={sourceY}
          x2={targetX}
          y2={targetY}
        >
          <stop offset="0%" stopColor={palette[phase % palette.length]}>
            <animate attributeName="stop-color" values={stop0} dur={morphDur} repeatCount="indefinite" />
          </stop>
          <stop offset="25%" stopColor={palette[(phase + 1) % palette.length]}>
            <animate attributeName="stop-color" values={stop1} dur={morphDur} repeatCount="indefinite" />
          </stop>
          <stop offset="50%" stopColor={palette[(phase + 2) % palette.length]}>
            <animate attributeName="stop-color" values={stop2} dur={morphDur} repeatCount="indefinite" />
          </stop>
          <stop offset="75%" stopColor={palette[(phase + 3) % palette.length]}>
            <animate attributeName="stop-color" values={stop3} dur={morphDur} repeatCount="indefinite" />
          </stop>
          <stop offset="100%" stopColor={palette[(phase + 4) % palette.length]}>
            <animate attributeName="stop-color" values={stop4} dur={morphDur} repeatCount="indefinite" />
          </stop>
        </linearGradient>

        {/* Gradient ánh kim sáng cho dòng bụi sao lướt dọc dải dây */}
        <linearGradient
          id={starGradId}
          gradientUnits="userSpaceOnUse"
          x1={sourceX}
          y1={sourceY}
          x2={targetX}
          y2={targetY}
        >
          <stop offset="0%" stopColor={isLight ? '#0284c7' : '#ffffff'} stopOpacity={isLight ? 0.9 : 0.95} />
          <stop offset="50%" stopColor={palette[(phase + 3) % palette.length]} stopOpacity="1">
            <animate attributeName="stop-color" values={stop3} dur={morphDur} repeatCount="indefinite" />
          </stop>
          <stop offset="100%" stopColor={isLight ? '#7c3aed' : '#ffffff'} stopOpacity={isLight ? 0.9 : 0.95} />
        </linearGradient>
      </defs>

      {/* Lớp 1: Tinh vân Dải Ngân Hà tỏa sáng mềm dọc đường cong (tự spotlight nhánh đang chạy) */}
      <path
        d={edgePath}
        fill="none"
        stroke={`url(#${galaxyGradId})`}
        strokeWidth={isActive ? (compact ? 8 : 11.5) : compact ? 5.2 : 8.2}
        strokeOpacity={
          runRunning && !isActive
            ? (isLight ? 0.1 : 0.12)
            : isLight ? (isActive ? 0.36 : 0.22) : isActive ? 0.48 : 0.28
        }
        strokeLinecap="round"
        filter={`url(#${glowFilterId})`}
      />

      {/* Lớp 2: Vầng quang lăng kính trung gian tạo chiều sâu nghệ thuật */}
      <path
        d={edgePath}
        fill="none"
        stroke={`url(#${galaxyGradId})`}
        strokeWidth={isActive ? (compact ? 4.2 : 5.6) : compact ? 3 : 4}
        strokeOpacity={
          runRunning && !isActive
            ? (isLight ? 0.12 : 0.12)
            : isLight ? (isActive ? 0.38 : 0.24) : isActive ? 0.42 : 0.24
        }
        strokeLinecap="round"
      />

      {/* Lớp 3: Lõi Dải Ngân Hà sắc nét chuyển sắc liên tục (tự dịu nhánh nhàn rỗi khi đội hình đang chạy) */}
      <path
        id={id}
        d={edgePath}
        fill="none"
        stroke={`url(#${galaxyGradId})`}
        strokeWidth={isActive ? (compact ? 2.4 : 3.0) : compact ? 1.85 : 2.35}
        strokeOpacity={
          runRunning && !isActive
            ? (isLight ? 0.46 : 0.42)
            : isLight ? 0.98 : isActive ? 1 : 0.92
        }
        strokeLinecap="round"
      />

      {/* Lớp 4: Dòng bụi sao lấp lánh trôi mềm theo quỹ đạo Bezier */}
      {showFlow && (
        <path
          d={edgePath}
          fill="none"
          stroke={`url(#${starGradId})`}
          strokeWidth={isActive ? (compact ? 1.8 : 2.2) : compact ? 1.25 : 1.55}
          strokeOpacity={isLight ? (isActive ? 0.85 : 0.55) : isActive ? 0.92 : 0.68}
          strokeLinecap="round"
          className={isActive ? 'ma-wire-stream-active' : 'ma-wire-stream-idle'}
        />
      )}

      {/* Lớp 5: Sao chổi đôi & hạt bụi sao chuyển màu lướt dọc Dải Ngân Hà */}
      {showFlow && (
        <>
          {/* Sao chổi chính — quầng tinh vân đổi màu */}
          <circle
            r={isActive ? (compact ? 5.5 : 7.5) : compact ? 4.2 : 5.8}
            fill={palette[(phase + 2) % palette.length]}
            opacity={isLight ? 0.34 : 0.48}
          >
            <animate attributeName="fill" values={cometColors} dur={morphDur} repeatCount="indefinite" />
            <animateMotion dur={cometDur} begin={leadBegin} repeatCount="indefinite" path={edgePath} />
          </circle>
          {/* Sao chổi chính — lõi ngôi sao sắc nét */}
          <circle
            r={isActive ? (compact ? 2.4 : 3.2) : compact ? 1.9 : 2.6}
            fill={isLight ? '#ffffff' : '#ffffff'}
            stroke={palette[(phase + 2) % palette.length]}
            strokeWidth={isLight ? 1.7 : 1.3}
          >
            <animate attributeName="stroke" values={cometColors} dur={morphDur} repeatCount="indefinite" />
            <animateMotion dur={cometDur} begin={leadBegin} repeatCount="indefinite" path={edgePath} />
          </circle>

          {/* Đuôi bụi sao 1 */}
          <circle
            r={compact ? 1.35 : 1.85}
            fill={palette[(phase + 3) % palette.length]}
            opacity={isLight ? 0.88 : 0.85}
          >
            <animate attributeName="fill" values={stop3} dur={morphDur} repeatCount="indefinite" />
            <animateMotion dur={cometDur} begin={tail1Begin} repeatCount="indefinite" path={edgePath} />
          </circle>

          {/* Đuôi bụi sao 2 */}
          <circle
            r={compact ? 0.95 : 1.3}
            fill={palette[(phase + 4) % palette.length]}
            opacity={isLight ? 0.72 : 0.68}
          >
            <animate attributeName="fill" values={stop4} dur={morphDur} repeatCount="indefinite" />
            <animateMotion dur={cometDur} begin={tail2Begin} repeatCount="indefinite" path={edgePath} />
          </circle>

          {/* Sao chổi thứ 2 lệch pha nửa vòng — giữ nhịp chảy Ngân Hà liên tục không đứt quãng */}
          <circle
            r={isActive ? (compact ? 4.4 : 5.8) : compact ? 3.2 : 4.4}
            fill={palette[(phase + 5) % palette.length]}
            opacity={isLight ? 0.28 : 0.4}
          >
            <animate attributeName="fill" values={cometColorsAlt} dur={morphDur} repeatCount="indefinite" />
            <animateMotion dur={cometDur} begin={twinBegin} repeatCount="indefinite" path={edgePath} />
          </circle>
          <circle
            r={isActive ? (compact ? 1.9 : 2.5) : compact ? 1.45 : 1.95}
            fill="#ffffff"
            stroke={palette[(phase + 5) % palette.length]}
            strokeWidth={isLight ? 1.45 : 1.1}
          >
            <animate attributeName="stroke" values={cometColorsAlt} dur={morphDur} repeatCount="indefinite" />
            <animateMotion dur={cometDur} begin={twinBegin} repeatCount="indefinite" path={edgePath} />
          </circle>
        </>
      )}

      {/* Huy hiệu Task / Tín hiệu nổi giữa dây nối — tự thích ứng Sáng/Tối tức thì qua CSS */}
      {showFlow && liveLabel && (
        <EdgeLabelRenderer>
          <div
            style={{
              position: 'absolute',
              transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
              pointerEvents: 'none',
            }}
            className={cn(
              'ma-edge-pill inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full backdrop-blur-md border text-[10px] font-mono font-bold tracking-wide whitespace-nowrap',
              pillToneCls
            )}
          >
            <span className={cn('w-1.5 h-1.5 rounded-full animate-pulse shrink-0', pillDot)} />
            <span>{liveLabel}</span>
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
};

const nodeTypes = { agentCard: AgentCardNode };
const edgeTypes = { signalEdge: SignalAnimatedEdge };

function computePositions(
  agents: MaAgentConfig[],
  preset: number,
  expanded: boolean
): Map<string, { x: number; y: number }> {
  const pos = new Map<string, { x: number; y: number }>();
  if (!agents.length) return pos;

  const leaders = agents.filter((a) => a.role === 'leader');
  const root = leaders.find((a) => a.primary && !a.backup) || leaders[0] || agents[0];
  const others = agents.filter((a) => a !== root);

  const dx = expanded ? 372 : 168;
  const dy = expanded ? 148 : 54;

  if (preset === 0) {
    // Cây ngang Trái -> Phải
    const totalH = Math.max(0, (others.length - 1) * dy);
    pos.set(root.id, { x: 22, y: totalH / 2 + 24 });
    others.forEach((c, idx) => {
      pos.set(c.id, { x: 22 + dx, y: 24 + idx * dy });
    });
  } else if (preset === 1) {
    // Phân cấp Trên -> Xuống
    const wx = expanded ? 246 : 112;
    const totalW = Math.max(0, (others.length - 1) * wx);
    pos.set(root.id, { x: totalW / 2 + 24, y: 18 });
    others.forEach((c, idx) => {
      pos.set(c.id, { x: 24 + idx * wx, y: 18 + (expanded ? 162 : 84) });
    });
  } else {
    // Tỏa tròn quanh Leader
    const r = expanded ? 216 : 94;
    const cx = r + 30;
    const cy = r + 24;
    pos.set(root.id, { x: cx, y: cy });
    others.forEach((c, idx) => {
      const ang = (idx / Math.max(1, others.length)) * Math.PI * 2 - Math.PI / 4;
      pos.set(c.id, {
        x: cx + Math.cos(ang) * r,
        y: cy + Math.sin(ang) * r * 0.78,
      });
    });
  }
  return pos;
}

function getBusyTaskForAgent(st: MaTabState | null, agentId: string): string {
  const hit = (st?.run?.tasks || []).find((t) => t.status === 'running' && t.agentId === agentId);
  return hit ? hit.id : '';
}

const MindMapCanvasInner: React.FC<{ expanded: boolean }> = ({ expanded }) => {
  const tabState = useMaStore((s) => s.tabState);
  const selectedAgentId = useMaStore((s) => s.selectedAgentId);
  const selectAgent = useMaStore((s) => s.selectAgent);
  const flowTextEnabled = useMaStore((s) => s.flowTextEnabled);
  const toggleFlowText = useMaStore((s) => s.toggleFlowText);
  const layoutPreset = useMaStore((s) => s.layoutPreset);
  const cycleLayoutPreset = useMaStore((s) => s.cycleLayoutPreset);
  const signals = useMaStore((s) => s.signals);
  const signalCount = useMaStore((s) => s.signalCount);
  const setViewMode = useMaStore((s) => s.setViewMode);

  const [presetToast, setPresetToast] = useState('');
  const [isLightTheme, setIsLightTheme] = useState(
    () => typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light'
  );
  const { fitView } = useReactFlow();

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const syncTheme = () =>
      setIsLightTheme(document.documentElement.dataset.theme === 'light');
    syncTheme();
    const obs = new MutationObserver(syncTheme);
    obs.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => obs.disconnect();
  }, []);

  const agents = tabState?.config?.agents || [];
  const running = tabState?.run?.status === 'running' || tabState?.run?.status === 'planning';
  const isVertical = layoutPreset === 1;

  const layoutKey = useMemo(
    () => `${agents.map((a) => a.id).join(',')}|${layoutPreset}|${expanded ? '1' : '0'}`,
    [agents, layoutPreset, expanded]
  );

  const [nodes, setNodes, onNodesChange] = useNodesState<Node<AgentNodeData>>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge<SignalEdgeData>>([]);

  // Khởi tạo / xếp lại toạ độ khi danh sách agent hoặc kiểu xếp đổi
  useEffect(() => {
    const coords = computePositions(agents, layoutPreset, expanded);
    const leaders = agents.filter((x) => x.role === 'leader');
    const rootAgent = leaders.find((x) => x.primary && !x.backup) || leaders[0] || agents[0];
    setNodes((prev) => {
      const prevPos = new Map(prev.map((n) => [n.id, n.position]));
      const sameLayout =
        prev.length === agents.length && prev.every((n, i) => n.id === agents[i]?.id);
      return agents.map((a, i) => {
        const busy = getBusyTaskForAgent(tabState, a.id);
        const leadActive =
          a.role === 'leader' &&
          running &&
          (tabState?.run?.leader?.onBackup ? !!a.backup : !a.backup);
        const isWorking = !!(leadActive || busy);

        let tone: AgentNodeData['tone'] = a.role === 'leader' ? 'indigo' : 'slate';
        let statusText = 'Sẵn sàng';
        if (!a.model) {
          tone = 'rose';
          statusText = 'Chưa chọn model';
        } else if (leadActive) {
          tone = 'emerald';
          statusText = 'Đang điều phối';
        } else if (busy) {
          tone = 'emerald';
          statusText = `Đang làm ${busy}`;
        } else if (running) {
          tone = 'amber';
          statusText = 'Đang chờ';
        }

        return {
          id: a.id,
          type: 'agentCard',
          position:
            (sameLayout ? null : prevPos.get(a.id)) || coords.get(a.id) || { x: 20, y: i * 70 },
          data: {
            code: `MA-${i + 1}`,
            name: a.name || ROLE_LABEL[a.role] || a.id,
            role: a.role,
            model: a.model,
            thinking: a.thinking || 'medium',
            statusText,
            tone,
            isWorking,
            isRoot: a === rootAgent,
            selected: selectedAgentId === a.id,
            expanded,
            vertical: isVertical,
            agentId: a.id,
          },
        };
      });
    });

    const t = setTimeout(() => {
      try {
        fitView({ padding: expanded ? 0.24 : 0.22, duration: 260 });
      } catch {}
    }, 45);
    return () => clearTimeout(t);
  }, [layoutKey]);

  // Cập nhật trạng thái màu/viền mà KHÔNG ghi đè vị trí người dùng đã kéo
  useEffect(() => {
    const leaders = agents.filter((x) => x.role === 'leader');
    const rootAgent = leaders.find((x) => x.primary && !x.backup) || leaders[0] || agents[0];
    setNodes((prev) =>
      prev.map((node) => {
        const idx = agents.findIndex((x) => x.id === node.id);
        if (idx < 0) return node;
        const a = agents[idx];
        const busy = getBusyTaskForAgent(tabState, a.id);
        const leadActive =
          a.role === 'leader' &&
          running &&
          (tabState?.run?.leader?.onBackup ? !!a.backup : !a.backup);
        const isWorking = !!(leadActive || busy);

        let tone: AgentNodeData['tone'] = a.role === 'leader' ? 'indigo' : 'slate';
        let statusText = 'Sẵn sàng';
        if (!a.model) {
          tone = 'rose';
          statusText = 'Chưa chọn model';
        } else if (leadActive) {
          tone = 'emerald';
          statusText = 'Đang điều phối';
        } else if (busy) {
          tone = 'emerald';
          statusText = `Đang làm ${busy}`;
        } else if (running) {
          tone = 'amber';
          statusText = 'Đang chờ';
        }

        return {
          ...node,
          data: {
            ...node.data,
            code: `MA-${idx + 1}`,
            name: a.name || ROLE_LABEL[a.role] || a.id,
            role: a.role,
            model: a.model,
            thinking: a.thinking || 'medium',
            statusText,
            tone,
            isWorking,
            isRoot: a === rootAgent,
            selected: selectedAgentId === a.id,
            expanded,
            vertical: isVertical,
            agentId: a.id,
          },
        };
      })
    );
  }, [tabState, selectedAgentId, running, expanded, isVertical]);

  // Dựng các dây kết nối Bezier phát sáng giữa Leader và các Agent khác
  useEffect(() => {
    if (agents.length < 2) {
      setEdges([]);
      return;
    }
    const leaders = agents.filter((a) => a.role === 'leader');
    const root = leaders.find((a) => a.primary && !a.backup) || leaders[0] || agents[0];
    const others = agents.filter((a) => a !== root);

    const nextEdges: Edge<SignalEdgeData>[] = others.map((target, edgeIndex) => {
      const busyTask = getBusyTaskForAgent(tabState, target.id);
      const planningPulse = tabState?.run?.status === 'planning';
      const sig = [...signals]
        .reverse()
        .find(
          (s) =>
            (s.fromId === root.id && s.toId === target.id) ||
            (s.fromId === target.id && s.toId === root.id)
        );
      return {
        id: `e-${root.id}-${target.id}`,
        source: root.id,
        target: target.id,
        type: 'signalEdge',
        className: isLightTheme ? 'ma-rf-edge-light' : 'ma-rf-edge-dark',
        data: {
          active: !!busyTask || !!planningPulse,
          runRunning: running,
          targetRole: target.role,
          edgeIndex,
          flowTextEnabled,
          signal: sig,
          activeTaskLabel: busyTask || (planningPulse ? 'Lập kế hoạch' : undefined),
          compact: !expanded,
          isLight: isLightTheme,
        },
      };
    });
    setEdges(nextEdges);
  }, [agents, tabState, signals, flowTextEnabled, expanded, running, isLightTheme]);

  const handleResetLayout = () => {
    const label = cycleLayoutPreset();
    setPresetToast(label.trim());
    setTimeout(() => setPresetToast(''), 1500);
  };

  const commBadgeCount = useMemo(() => {
    const evLen = (tabState?.run?.events || []).length;
    return evLen || signalCount;
  }, [tabState?.run?.events?.length, signalCount]);

  return (
    <div className="flex flex-col h-full min-h-0 select-none">
      {/* Header phẳng chuẩn Bento IDE cao 38px đồng bộ toàn khung */}
      <div className="ma-bento-head flex items-center justify-between px-3 h-[38px] shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="ma-bento-title text-[12.5px] font-semibold tracking-tight truncate">
            {expanded ? 'Sơ đồ luồng kết nối Multi-Agent' : 'Sơ đồ kết nối'}
          </span>
          {presetToast && (
            <span className="text-[10.5px] text-emerald-400 font-medium truncate ml-1">
              · {presetToast}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          {!expanded ? (
            <>
              <button
                type="button"
                onClick={handleResetLayout}
                title="Đổi kiểu sắp xếp sơ đồ"
                className="ma-icon-btn w-6 h-6 rounded-[6px] inline-flex items-center justify-center cursor-pointer transition-colors"
              >
                <RotateCcw className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={() => setViewMode('mindmap')}
                title="Mở rộng toàn khung MindMap (Alt+2)"
                className="ma-icon-btn w-6 h-6 rounded-[6px] inline-flex items-center justify-center cursor-pointer transition-colors"
              >
                <Maximize2 className="w-3 h-3" />
              </button>
            </>
          ) : (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={toggleFlowText}
                className={cn(
                  'ma-head-action inline-flex items-center gap-1.5 h-6 px-2.5 rounded-[6px] text-[11px] font-medium cursor-pointer transition-all',
                  flowTextEnabled && 'is-active'
                )}
              >
                <Sparkles
                  className={cn('w-3 h-3', flowTextEnabled ? 'text-emerald-400' : 'text-zinc-500')}
                />
                <span>Nhãn luồng: {flowTextEnabled ? 'bật' : 'tắt'}</span>
              </button>
              <span
                title="Số tín hiệu sự kiện trong phiên"
                className="ma-count-pill px-2 py-0.5 rounded-[5px] font-mono text-[10.5px] tabular-nums"
              >
                {commBadgeCount} tín hiệu
              </span>
              <button
                type="button"
                onClick={handleResetLayout}
                title="Đổi kiểu sắp xếp sơ đồ"
                className="ma-head-action inline-flex items-center gap-1 h-6 px-2.5 rounded-[6px] text-[11px] font-medium cursor-pointer transition-colors"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Xếp lại</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Khung vẽ React Flow giữ trọn dải Ngân Hà 5 lớp chuyển sắc */}
      <div className="flex-1 min-h-0 relative ma-mindmap-canvas overflow-hidden">
        {!agents.length ? (
          <div className="flex items-center justify-center h-full text-[12px] text-zinc-500">
            Chưa có sơ đồ Agent
          </div>
        ) : (
          <ReactFlow
            nodes={nodes}
            edges={edges}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onNodeClick={(_e, n) => {
              selectAgent(n.id);
            }}
            onNodeDoubleClick={(_e, n) => {
              if (window.FP?.maTermPickAgent) window.FP.maTermPickAgent(n.id);
            }}
            fitView
            fitViewOptions={{ padding: expanded ? 0.24 : 0.2 }}
            proOptions={{ hideAttribution: true }}
            minZoom={0.35}
            maxZoom={2.2}
            panOnDrag
            zoomOnScroll
          >
            <Background
              variant={BackgroundVariant.Dots}
              gap={expanded ? 20 : 16}
              size={isLightTheme ? 1.2 : 1.05}
              color={isLightTheme ? 'rgba(51, 65, 85, 0.18)' : 'rgba(148, 163, 255, 0.14)'}
            />
          </ReactFlow>
        )}
      </div>
    </div>
  );
};

export const AgentFlowMindMap: React.FC<{ expanded?: boolean }> = ({ expanded = false }) => {
  return (
    <ReactFlowProvider>
      <MindMapCanvasInner expanded={expanded} />
    </ReactFlowProvider>
  );
};
