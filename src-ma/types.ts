// Kiểu dữ liệu khớp 100% với state từ main process (ma-manager.js / ma-orchestrator.js)

export type AgentRole = 'leader' | 'worker' | 'tester';

export interface MaAgentConfig {
  id: string;
  role: AgentRole;
  name: string;
  model: string;
  thinking?: string;
  primary?: boolean;
  backup?: boolean;
}

export interface MaTaskReport {
  summary?: string;
  files_or_areas_examined?: string[];
  changes_made?: string[];
  findings?: string[];
  evidence?: string[];
  blockers?: string[];
}

export interface MaVerdict {
  verdict: string;
  summary?: string;
}

export type TaskStatus = 'queued' | 'running' | 'waiting' | 'completed' | 'failed' | 'cancelled';

export interface MaTask {
  id: string;
  title: string;
  status: TaskStatus;
  agentId?: string;
  deps?: string[];
  attempts?: number;
  testerError?: string;
  startedAt?: number;
  verdict?: MaVerdict;
  report?: MaTaskReport;
  warnings?: string[];
  error?: string;
  partial?: string;
}

export interface MaEvent {
  type: string;
  ts: number;
  runId?: string;
  agentId?: string;
  taskId?: string;
  [key: string]: any;
}

export interface MaProgress {
  agentId: string;
  taskId?: string;
  elapsedSec?: number;
  idleSec?: number;
  extendedCount?: number;
  ts?: number;
  done?: boolean;
}

export type RunStatus = 'idle' | 'planning' | 'running' | 'finished' | 'stopped' | 'failed';

export interface MaRunState {
  files?: string[];
  filesChanged?: boolean;
  folder?: string;
  runId: string;
  status: RunStatus;
  goal?: string;
  round?: number;
  remainingSec?: number | null;
  startedAt?: number;
  endedAt?: number;
  endReason?: string;
  error?: string;
  logFile?: string;
  finalSummary?: string;
  limits?: Record<string, any>;
  leader?: { onBackup?: boolean } | null;
  tasks?: MaTask[];
  events?: MaEvent[];
  progress?: MaProgress[];
}

export interface MaTabState {
  tab: {
    id: string;
    title?: string;
    folder?: string;
    error?: string;
    kind?: string;
  };
  valid: boolean;
  errors?: { message: string }[];
  mode?: string;
  config: {
    agents: MaAgentConfig[];
    limits?: Record<string, any>;
    templates?: Record<string, any>;
  };
  limits?: Record<string, any>;
  defaults?: any;
  run?: MaRunState | null;
  projectFiles?: string[];
  responseStyle?: { id: string; name: string } | null;
  autoResponseStyle?: boolean;
  responseStyles?: Record<string, string>;
  lastRun?: {
    finalSummary?: string;
    runId?: string;
    status?: string;
    endReason?: string;
    goal?: string;
  } | null;
  sessions?: { alive?: boolean; agentId?: string; sessionId?: string }[];
  layout?: {
    split?: number;
    leftW?: number;
    rightW?: number;
    leftTopRatio?: number;
    mindOpen?: boolean;
    graphOpen?: boolean;
    [key: string]: any;
  };
}

export interface CommSignal {
  id: string;
  fromId: string;
  toId: string;
  label: string;
  tone: 'emerald' | 'blue' | 'amber' | 'rose' | 'violet';
  ts: number;
}

export type WorkspaceMode = 'plan' | 'mindmap' | 'graph';
export type LeaderStreamTab = 'plan' | 'decision' | 'final';
export type EventFilterMode = 'all' | 'important';

export interface MaAttachment {
  uid: string;
  kind: 'file' | 'image';
  name: string;
  rel?: string;
  path?: string;
  size?: number;
  content?: string;
  dataUrl?: string;
  binary?: boolean;
  truncated?: boolean;
}

declare global {
  interface Window {
    freePi: Record<string, any>;
    FP: Record<string, any>;
    __FP_MA_SYNC__?: (payload?: any) => void;
    __FP_MA_SIGNAL__?: (ev: MaEvent, st: MaTabState) => void;
    __FP_MA_GET_ATTACHMENTS__?: (tabId: string) => MaAttachment[];
    __FP_MA_CLEAR_ATTACHMENTS__?: (tabId: string) => void;
  }
}
