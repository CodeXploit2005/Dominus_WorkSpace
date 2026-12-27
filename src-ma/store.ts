import { create } from 'zustand';
import type {
  CommSignal,
  EventFilterMode,
  LeaderStreamTab,
  MaAttachment,
  MaEvent,
  MaTabState,
  WorkspaceMode,
} from './types';

interface ColLayout {
  leftW: number;       // px (240..440)
  rightW: number;      // px (260..520)
  leftTopRatio: number; // tỉ lệ chiều cao vùng AGENTS phía trên cột trái (0.28..0.75)
}

interface MaStore {
  activeTabId: string | null;
  tabState: MaTabState | null;
  goalDrafts: Record<string, string>;
  attachmentsByTab: Record<string, MaAttachment[]>;
  progMap: Record<
    string,
    { elapsedSec: number; idleSec: number; extendedCount: number; ts: number }
  >;
  remainAnchor: { sec: number; ts: number } | null;
  nowTs: number;

  viewMode: WorkspaceMode;
  streamTab: LeaderStreamTab;
  eventFilter: EventFilterMode;
  selectedAgentId: string | null;
  expandedTasks: Record<string, boolean>;
  expandedEvents: Record<string, boolean>;

  flowTextEnabled: boolean;
  layoutPreset: number; // 0: Ngang (Trái→Phải), 1: Dọc (Trên→Xuống), 2: Vòng tâm
  signals: CommSignal[];
  signalCount: number;

  colLayout: ColLayout;
  shortcutOpen: boolean;
  autoMorph: boolean;

  // Actions
  syncFromHost: () => void;
  pushEventSignal: (ev: MaEvent, st: MaTabState) => void;
  setGoalDraft: (tabId: string, val: string) => void;
  addAttachments: (tabId: string, items: Omit<MaAttachment, 'uid'>[]) => void;
  removeAttachment: (tabId: string, uid: string) => void;
  clearAttachments: (tabId: string) => void;
  setViewMode: (mode: WorkspaceMode) => void;
  setStreamTab: (tab: LeaderStreamTab) => void;
  setEventFilter: (f: EventFilterMode) => void;
  selectAgent: (agentId: string | null) => void;
  toggleTaskExpand: (taskId: string) => void;
  toggleEventExpand: (evKey: string) => void;
  toggleFlowText: () => void;
  cycleLayoutPreset: () => string;
  updateColLayout: (patch: Partial<ColLayout>, persist?: boolean) => void;
  setShortcutOpen: (open: boolean) => void;
  setAutoMorph: (on: boolean) => void;
  toggleAutoMorph: () => void;
  tickNow: () => void;
}

const LAYOUT_NAMES = ['Cây ngang (Trái → Phải)', 'Phân cấp (Trên → Xuống)', ' Tỏa tròn (Radial)'];

const loadSavedColLayout = (): ColLayout => {
  try {
    const raw = localStorage.getItem('fp_ma_col_layout_v2');
    if (raw) {
      const p = JSON.parse(raw);
      return {
        leftW: Math.min(440, Math.max(230, Number(p.leftW) || 286)),
        rightW: Math.min(540, Math.max(260, Number(p.rightW) || 348)),
        leftTopRatio: Math.min(0.75, Math.max(0.28, Number(p.leftTopRatio) || 0.52)),
      };
    }
  } catch {}
  return { leftW: 286, rightW: 348, leftTopRatio: 0.52 };
};

export const useMaStore = create<MaStore>((set, get) => ({
  activeTabId: null,
  tabState: null,
  goalDrafts: {},
  attachmentsByTab: {},
  progMap: {},
  remainAnchor: null,
  nowTs: Date.now(),

  viewMode: 'plan',
  streamTab: 'plan',
  eventFilter: 'important',
  selectedAgentId: null,
  expandedTasks: {},
  expandedEvents: {},

  flowTextEnabled: true,
  layoutPreset: 0,
  signals: [],
  signalCount: 0,

  colLayout: loadSavedColLayout(),
  shortcutOpen: false,
  autoMorph:
    typeof window !== 'undefined' && typeof window.FP?.isAutoMorphEnabled === 'function'
      ? !!window.FP.isAutoMorphEnabled()
      : true,

  syncFromHost: () => {
    const FP = window.FP;
    if (!FP || !FP.MA) return;
    const activeTab = typeof FP.activeTab === 'function' ? FP.activeTab() : null;
    const isMa = activeTab && activeTab.kind === 'multiagent';
    if (!isMa) {
      set({ activeTabId: null, tabState: null });
      return;
    }
    const tabId = activeTab.id;
    const rawSt: MaTabState | null = FP.MA.states?.get(tabId) || null;
    // Clone tham chiếu nông để React nhận biết thay đổi mỗi đợt sync
    const clonedSt: MaTabState | null = rawSt
      ? {
          ...rawSt,
          config: rawSt.config
            ? { ...rawSt.config, agents: [...(rawSt.config.agents || [])] }
            : { agents: [] },
          run: rawSt.run
            ? {
                ...rawSt.run,
                tasks: [...(rawSt.run.tasks || [])],
                events: [...(rawSt.run.events || [])],
                progress: [...(rawSt.run.progress || [])],
              }
            : null,
        }
      : null;

    const hostGoal = FP.MA.goals?.get(tabId);
    const curGoals = get().goalDrafts;
    const nextGoals =
      typeof hostGoal === 'string' && curGoals[tabId] === undefined
        ? { ...curGoals, [tabId]: hostGoal }
        : curGoals;

    const progObj: Record<
      string,
      { elapsedSec: number; idleSec: number; extendedCount: number; ts: number }
    > = {};
    if (FP.MA.prog instanceof Map) {
      for (const [k, v] of FP.MA.prog.entries()) {
        progObj[k] = v;
      }
    }

    const hostFilter = FP.MA.filter?.get(tabId) as EventFilterMode | undefined;
    const hostStream = FP.MA.stream?.get(tabId) as LeaderStreamTab | undefined;

    let remainAnchor = get().remainAnchor;
    if (clonedSt?.run && typeof clonedSt.run.remainingSec === 'number') {
      if (FP.MA.remain && typeof FP.MA.remain.sec === 'number') {
        remainAnchor = { sec: FP.MA.remain.sec, ts: FP.MA.remain.ts || Date.now() };
      } else {
        remainAnchor = { sec: clonedSt.run.remainingSec, ts: Date.now() };
      }
    } else {
      remainAnchor = null;
    }

    // Áp dụng khung đồ thị tri thức nếu đang ở tab 'graph'
    const currentViewMode = get().viewMode;
    const gwrap = document.getElementById('maGraphWrap');
    if (gwrap) {
      gwrap.hidden = currentViewMode !== 'graph';
      if (currentViewMode === 'graph' && typeof FP.maGraphLoad === 'function') {
        FP.maGraphLoad(tabId);
      }
    }

    set({
      activeTabId: tabId,
      tabState: clonedSt,
      goalDrafts: nextGoals,
      progMap: progObj,
      remainAnchor,
      nowTs: Date.now(),
      ...(hostFilter ? { eventFilter: hostFilter } : {}),
      ...(hostStream ? { streamTab: hostStream } : {}),
    });
  },

  pushEventSignal: (ev: MaEvent, st: MaTabState) => {
    const agents = st?.config?.agents || [];
    if (!agents.length) return;
    const lead =
      agents.find((a) => a.role === 'leader' && !a.backup) ||
      agents.find((a) => a.role === 'leader') ||
      agents[0];
    const tester = agents.find((a) => a.role === 'tester');
    if (!lead) return;

    let fromId = '';
    let toId = '';
    let label = '';
    let tone: CommSignal['tone'] = 'blue';

    if (ev.type === 'task_start' && ev.agentId) {
      fromId = lead.id;
      toId = ev.agentId;
      label = `Giao ${ev.taskId || 'task'}`;
      tone = 'blue';
    } else if (ev.type === 'task_report' && ev.agentId) {
      fromId = ev.agentId;
      toId = lead.id;
      label = ev.error ? `Lỗi ${ev.taskId || ''}` : `Báo cáo ${ev.taskId || ''}`;
      tone = ev.error ? 'rose' : 'emerald';
    } else if (ev.type === 'test_start' && tester) {
      fromId = lead.id;
      toId = tester.id;
      label = `Kiểm tra ${ev.taskId || ''}`;
      tone = 'violet';
    } else if (ev.type === 'verdict' && tester) {
      fromId = tester.id;
      toId = lead.id;
      label = `${ev.verdict || 'Kết luận'} ${ev.taskId || ''}`.trim();
      tone = String(ev.verdict).toUpperCase() === 'PASS' ? 'emerald' : 'amber';
    } else if (ev.type === 'retry' && ev.agentId) {
      fromId = lead.id;
      toId = ev.agentId;
      label = `Làm lại ${ev.taskId || ''}`;
      tone = 'amber';
    } else if (ev.type === 'rescue' && ev.agentId) {
      fromId = lead.id;
      toId = ev.agentId;
      label = 'Nhắc báo cáo';
      tone = 'amber';
    }

    if (!fromId || !toId || fromId === toId) return;

    const sig: CommSignal = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      fromId,
      toId,
      label,
      tone,
      ts: Date.now(),
    };

    set((s) => ({
      signals: [...s.signals.filter((x) => Date.now() - x.ts < 3400), sig].slice(-8),
      signalCount: s.signalCount + 1,
    }));

    setTimeout(() => {
      set((s) => ({
        signals: s.signals.filter((x) => x.id !== sig.id),
      }));
    }, 3200);
  },

  setGoalDraft: (tabId: string, val: string) => {
    if (window.FP?.MA?.goals) {
      window.FP.MA.goals.set(tabId, val);
    }
    const legacyInput = document.getElementById('maGoal') as HTMLTextAreaElement | null;
    if (legacyInput && legacyInput.value !== val) {
      legacyInput.value = val;
    }
    set((s) => ({
      goalDrafts: { ...s.goalDrafts, [tabId]: val },
    }));
  },

  addAttachments: (tabId: string, items: Omit<MaAttachment, 'uid'>[]) => {
    if (!tabId || !items.length) return;
    set((s) => {
      const cur = s.attachmentsByTab[tabId] || [];
      const next = [...cur];
      for (const raw of items) {
        if (next.length >= 24) break;
        const dup =
          raw.path && next.some((x) => x.path && x.path === raw.path);
        if (dup) continue;
        next.push({
          ...raw,
          uid: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        });
      }
      return {
        attachmentsByTab: { ...s.attachmentsByTab, [tabId]: next },
      };
    });
  },

  removeAttachment: (tabId: string, uid: string) => {
    if (!tabId) return;
    set((s) => ({
      attachmentsByTab: {
        ...s.attachmentsByTab,
        [tabId]: (s.attachmentsByTab[tabId] || []).filter((x) => x.uid !== uid),
      },
    }));
  },

  clearAttachments: (tabId: string) => {
    if (!tabId) return;
    set((s) => ({
      attachmentsByTab: { ...s.attachmentsByTab, [tabId]: [] },
    }));
  },

  setViewMode: (mode: WorkspaceMode) => {
    const tabId = get().activeTabId;
    const gwrap = document.getElementById('maGraphWrap');
    if (gwrap) {
      gwrap.hidden = mode !== 'graph';
      if (mode === 'graph' && tabId && window.FP?.maGraphLoad) {
        window.FP.maGraphLoad(tabId);
      }
    }
    if (tabId && window.freePi?.maLayout) {
      window.freePi
        .maLayout(tabId, {
          graphOpen: mode === 'graph',
          mindOpen: mode === 'mindmap',
        })
        .catch(() => {});
    }
    set({ viewMode: mode });
  },

  setStreamTab: (tab: LeaderStreamTab) => {
    const id = get().activeTabId;
    if (id && window.FP?.MA?.stream) {
      window.FP.MA.stream.set(id, tab);
    }
    set({ streamTab: tab });
  },

  setEventFilter: (f: EventFilterMode) => {
    const id = get().activeTabId;
    if (id && window.FP?.MA?.filter) {
      window.FP.MA.filter.set(id, f);
    }
    set({ eventFilter: f });
  },

  selectAgent: (agentId: string | null) => {
    set({ selectedAgentId: agentId });
  },

  toggleTaskExpand: (taskId: string) => {
    set((s) => ({
      expandedTasks: { ...s.expandedTasks, [taskId]: !s.expandedTasks[taskId] },
    }));
  },

  toggleEventExpand: (evKey: string) => {
    set((s) => ({
      expandedEvents: { ...s.expandedEvents, [evKey]: !s.expandedEvents[evKey] },
    }));
  },

  toggleFlowText: () => {
    set((s) => ({ flowTextEnabled: !s.flowTextEnabled }));
  },

  cycleLayoutPreset: () => {
    const next = (get().layoutPreset + 1) % LAYOUT_NAMES.length;
    set({ layoutPreset: next });
    return LAYOUT_NAMES[next];
  },

  updateColLayout: (patch: Partial<ColLayout>, persist = false) => {
    const merged: ColLayout = {
      ...get().colLayout,
      ...patch,
    };
    merged.leftW = Math.min(460, Math.max(230, Math.round(merged.leftW)));
    merged.rightW = Math.min(560, Math.max(250, Math.round(merged.rightW)));
    merged.leftTopRatio = Math.min(0.76, Math.max(0.25, merged.leftTopRatio));
    set({ colLayout: merged });

    if (persist) {
      try {
        localStorage.setItem('fp_ma_col_layout_v2', JSON.stringify(merged));
      } catch {}
      const id = get().activeTabId;
      if (id && window.freePi?.maLayout) {
        window.freePi.maLayout(id, merged).catch(() => {});
      }
    }
  },

  setShortcutOpen: (open: boolean) => set({ shortcutOpen: open }),

  setAutoMorph: (on: boolean) => {
    set({ autoMorph: !!on });
    if (typeof window !== 'undefined' && typeof window.FP?.setAutoMorph === 'function') {
      if (window.FP.isAutoMorphEnabled?.() !== !!on) {
        window.FP.setAutoMorph(!!on, { persist: true });
      }
    }
  },

  toggleAutoMorph: () => {
    const next = !get().autoMorph;
    get().setAutoMorph(next);
    if (typeof window !== 'undefined' && typeof window.FP?.toast === 'function') {
      window.FP.toast(
        next
          ? 'Tự biến hình Multi-Agent: BẬT — tự spotlight nhánh đang chạy & tóm tắt khi xong'
          : 'Tự biến hình Multi-Agent: TẮT — giữ bố cục thủ công'
      );
    }
  },

  tickNow: () => set({ nowTs: Date.now() }),
}));

if (typeof window !== 'undefined') {
  window.addEventListener('dominus:automorph-change', (ev: Event) => {
    const detail = (ev as CustomEvent<{ enabled?: boolean }>).detail;
    if (detail && typeof detail.enabled === 'boolean') {
      useMaStore.setState({ autoMorph: detail.enabled });
    }
  });
  window.__FP_MA_GET_ATTACHMENTS__ = (tabId: string) =>
    useMaStore.getState().attachmentsByTab[tabId] || [];
  window.__FP_MA_CLEAR_ATTACHMENTS__ = (tabId: string) =>
    useMaStore.getState().clearAttachments(tabId);
}
