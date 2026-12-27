import { ProjectResults } from './ProjectResults';
import React, { useRef, useEffect, useState, useMemo } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  Play,
  AlertTriangle,
  ArrowUpRight,
  ArrowRight,
  Box,
  Code2,
  ClipboardCheck,
  Layers,
  ChevronDown,
  ChevronRight,
  CheckCircle2,
  AlertCircle,
  XCircle,
  Sparkles,
  FolderOpen,
  Paperclip,
  Image as ImageIcon,
  AtSign,
  FileCode2,
  Search,
  X,
  UploadCloud,
  RotateCcw,
  SlidersHorizontal,
  Crown,
  ShieldCheck,
} from 'lucide-react';
import { useMaStore } from '../store';
import {
  agentNameOf,
  END_LABEL,
  formatRunDiagnostic,
  renderSafeMd,
  RUN_LABEL,
  TASK_LABEL,
} from '../labels';
import { cn } from '../utils';
import type { LeaderStreamTab, MaAttachment, MaTask } from '../types';

const STREAM_TABS: { id: LeaderStreamTab; label: string }[] = [
  { id: 'plan', label: 'Kế hoạch' },
  { id: 'decision', label: 'Quyết định' },
  { id: 'final', label: 'Kết luận' },
];

interface WorkspaceFileItem {
  name: string;
  rel: string;
  path: string;
}

function fmtSize(bytes?: number): string {
  const n = Number(bytes) || 0;
  if (!n) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export const CenterStreamAndTasks: React.FC<{
  liveStage?: string;
  autoMorph?: boolean;
}> = ({ liveStage = 'idle', autoMorph = true }) => {
  const activeTabId = useMaStore((s) => s.activeTabId);
  const tabState = useMaStore((s) => s.tabState);
  const goalDrafts = useMaStore((s) => s.goalDrafts);
  const setGoalDraft = useMaStore((s) => s.setGoalDraft);
  const attachmentsByTab = useMaStore((s) => s.attachmentsByTab);
  const addAttachments = useMaStore((s) => s.addAttachments);
  const removeAttachment = useMaStore((s) => s.removeAttachment);
  const streamTab = useMaStore((s) => s.streamTab);
  const setStreamTab = useMaStore((s) => s.setStreamTab);
  const progMap = useMaStore((s) => s.progMap);
  const nowTs = useMaStore((s) => s.nowTs);
  const expandedTasks = useMaStore((s) => s.expandedTasks);
  const toggleTaskExpand = useMaStore((s) => s.toggleTaskExpand);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const mentionInputRef = useRef<HTMLInputElement | null>(null);
  const dragDepthRef = useRef(0);

  const run = tabState?.run;
  const running = run?.status === 'running' || run?.status === 'planning';
  const tasks = run?.tasks || [];
  const goalValue = (activeTabId && goalDrafts[activeTabId]) || '';
  const stagedAtts: MaAttachment[] = (activeTabId && attachmentsByTab[activeTabId]) || [];

  const [choice, setChoice] = useState<{ key: string; value: boolean }>();
  const [isDragging, setIsDragging] = useState(false);
  const [mentionOpen, setMentionOpen] = useState(false);
  const [mentionQuery, setMentionQuery] = useState('');
  const [mentionFiles, setMentionFiles] = useState<WorkspaceFileItem[]>([]);
  const [mentionIdx, setMentionIdx] = useState(0);
  const [mentionLoading, setMentionLoading] = useState(false);

  const key = activeTabId + ':' + (run?.runId || '');
  // Mặc định LUÔN ghi trực tiếp kết quả vào đúng thư mục Workspace mà người dùng đã chọn/liên kết;
  // chỉ tạo thư mục con ngẫu nhiên khi người dùng tự tick chọn "Thư mục con riêng".
  const separate = choice?.key === key ? choice.value : false;
  const finished = run?.status === 'finished' || (!run && !!tabState?.lastRun);
  const scroll = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (finished) scroll.current?.scrollTo(0, 0);
  }, [finished, key]);

  useEffect(() => {
    setMentionOpen(false);
    setMentionQuery('');
  }, [activeTabId]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(132, Math.max(40, el.scrollHeight))}px`;
  }, [goalValue]);

  const filteredMentions = useMemo(() => {
    const q = mentionQuery.trim().toLowerCase();
    if (!q) return mentionFiles.slice(0, 40);
    return mentionFiles
      .filter(
        (f) => f.name.toLowerCase().includes(q) || f.rel.toLowerCase().includes(q)
      )
      .slice(0, 40);
  }, [mentionFiles, mentionQuery]);

  useEffect(() => {
    setMentionIdx(0);
  }, [mentionQuery, mentionFiles]);

  const openMentionPicker = async (focusSearch = true) => {
    if (!activeTabId || running || !window.freePi?.workspaceFiles) return;
    setMentionOpen(true);
    setMentionLoading(true);
    setMentionQuery('');
    try {
      const r = await window.freePi.workspaceFiles(activeTabId);
      setMentionFiles(Array.isArray(r?.files) ? r.files : []);
    } catch {
      setMentionFiles([]);
    } finally {
      setMentionLoading(false);
      if (focusSearch) {
        setTimeout(() => mentionInputRef.current?.focus(), 20);
      }
    }
  };

  const handleSelectMentionFile = async (f: WorkspaceFileItem) => {
    if (!activeTabId) return;
    setMentionOpen(false);
    if (goalValue.endsWith('@')) {
      setGoalDraft(activeTabId, goalValue.slice(0, -1));
    }
    try {
      const r = await window.freePi?.readDroppedPaths?.([f.path], activeTabId);
      const valid = (r?.items || []).filter((x: any) => x && x.ok !== false);
      if (valid.length) {
        addAttachments(activeTabId, valid);
      } else if (r?.items?.[0]?.error) {
        window.FP?.toast?.(r.items[0].error);
      }
    } catch {}
    textareaRef.current?.focus();
  };

  const handlePickFiles = async (mode: 'all' | 'image') => {
    if (!activeTabId || running || !window.freePi?.pickChatFiles) return;
    try {
      const r = await window.freePi.pickChatFiles({ id: activeTabId, mode });
      if (!r || r.cancelled) return;
      const okItems: Omit<MaAttachment, 'uid'>[] = [];
      for (const it of r.items || []) {
        if (it && it.ok !== false) okItems.push(it);
        else if (it?.error) window.FP?.toast?.(`${it.name || 'Tệp'}: ${it.error}`);
      }
      if (okItems.length) addAttachments(activeTabId, okItems);
      textareaRef.current?.focus();
    } catch {}
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (!activeTabId || running) return;
    const items = Array.from(e.clipboardData?.items || []);
    const imgItems = items.filter((it) => it.type.startsWith('image/'));
    if (!imgItems.length) return;
    e.preventDefault();
    imgItems.forEach((it) => {
      const file = it.getAsFile();
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async () => {
        const dataUrl = String(reader.result || '');
        if (!dataUrl) return;
        const ext = (file.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
        const fname = file.name || `paste-${Date.now()}.${ext}`;
        let savedPath = '';
        let savedRel = fname;
        if (window.freePi?.savePastedImage) {
          try {
            const sv = await window.freePi.savePastedImage(dataUrl, fname, activeTabId);
            if (sv?.ok) {
              savedPath = sv.path || '';
              savedRel = sv.rel || fname;
            }
          } catch {}
        }
        addAttachments(activeTabId, [
          {
            kind: 'image',
            name: fname,
            rel: savedRel,
            path: savedPath,
            size: file.size,
            dataUrl,
          },
        ]);
      };
      reader.readAsDataURL(file);
    });
  };

  const handleDragEnter = (e: React.DragEvent) => {
    if (running || !e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsDragging(true);
  };

  const handleDragOver = (e: React.DragEvent) => {
    if (running || !e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
  };

  const handleDragLeave = (e: React.DragEvent) => {
    if (!isDragging) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setIsDragging(false);
  };

  const handleDrop = async (e: React.DragEvent) => {
    if (!activeTabId || running) return;
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDragging(false);
    const files = Array.from(e.dataTransfer?.files || []) as (File & { path?: string })[];
    if (!files.length) return;
    const paths = files.map((f) => f.path).filter((p): p is string => !!p);
    if (paths.length && window.freePi?.readDroppedPaths) {
      const r = await window.freePi.readDroppedPaths(paths, activeTabId);
      const valid = (r?.items || []).filter((x: any) => x && x.ok !== false);
      if (valid.length) addAttachments(activeTabId, valid);
    }
  };

  const zoomImage = (dataUrl?: string) => {
    if (!dataUrl) return;
    const modal = document.getElementById('imgPreviewModal');
    const img = document.getElementById('imgPreviewTarget') as HTMLImageElement | null;
    if (modal && img) {
      img.src = dataUrl;
      modal.hidden = false;
    }
  };

  const handleGoalChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    if (!activeTabId) return;
    const val = e.target.value;
    setGoalDraft(activeTabId, val);
    if (/(?:^|\s)@$/.test(val) && !mentionOpen) {
      openMentionPicker(true);
    }
  };

  const handleGoalKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Escape' && mentionOpen) {
      e.preventDefault();
      setMentionOpen(false);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (!running && window.FP?.maStart) {
        window.FP.maStart();
      }
    }
  };

  const handleRunClick = () => {
    if (running) {
      if (window.FP?.maStop) window.FP.maStop();
      return;
    }
    if (window.FP?.maStart) window.FP.maStart();
  };

  const handleRetryRun = () => {
    if (running) return;
    const fallbackGoal = run?.goal || tabState?.lastRun?.goal || '';
    if (activeTabId && !goalValue.trim() && fallbackGoal) {
      setGoalDraft(activeTabId, fallbackGoal);
    }
    setTimeout(() => {
      if (window.FP?.maStart) window.FP.maStart();
    }, 10);
  };

  const handleOpenLog = (logFile?: string) => {
    if (logFile && window.freePi?.showInFolder) {
      window.freePi.showInFolder(logFile);
    }
  };

  const diag =
    run && (run.status === 'stopped' || run.status === 'failed')
      ? formatRunDiagnostic(run)
      : null;

  // Phiên bị gián đoạn trước khi có task nào chạy (ví dụ HTTP 503 hàng đợi đầy):
  // Hiển thị 1 Thẻ Chẩn đoán & Thử lại duy nhất — xoá sạch 3 hộp rỗng chồng lên nhau!
  const isPreTaskStopped = !!(
    run &&
    diag &&
    diag.preTaskStop &&
    tasks.length === 0 &&
    !run.finalSummary
  );

  // Chỉ hiển thị thanh chuyển Kế hoạch / Quyết định / Kết luận khi thực sự có tiến trình điều phối
  const showStreamTabs = !!(
    run &&
    !isPreTaskStopped &&
    (running || tasks.length > 0 || !!run.finalSummary)
  );

  const renderLeaderStreamContent = () => {
    if (!run) return null;

    if (streamTab === 'plan') {
      const planEv = [...(run.events || [])].reverse().find((e) => e.type === 'plan');
      if (!tasks.length && !planEv?.notes) {
        if (run.status === 'planning') {
          return (
            <div className="flex items-center gap-2.5 py-1.5 text-[12.8px] font-medium text-violet-300">
              <span className="ma-eq5" aria-hidden="true">
                <i />
                <i />
                <i />
                <i />
                <i />
              </span>
              <span className="ma-think-shimmer">
                Leader đang phân tích yêu cầu &amp; lập kế hoạch điều phối...
              </span>
            </div>
          );
        }
        return (
          <div className="text-[12px] text-zinc-400 py-1">
            Chưa có danh sách công việc trong phiên này.
          </div>
        );
      }
      return (
        <div className="space-y-1.5 text-[12.5px] text-zinc-300">
          {planEv?.notes ? (
            <div className="text-zinc-200 leading-relaxed whitespace-pre-wrap">
              {String(planEv.notes).slice(0, 900)}
            </div>
          ) : (
            <div className="text-zinc-400">
              Leader đã phân rã mục tiêu thành <b className="text-zinc-100">{tasks.length}</b> hạng mục công việc
              {planEv?.usedBackup ? ' (qua Leader dự phòng).' : '.'}
            </div>
          )}
        </div>
      );
    }

    if (streamTab === 'decision') {
      const decisions = (run.events || [])
        .filter((e) => e.type === 'decision')
        .slice(-6)
        .reverse();
      if (!decisions.length) {
        return (
          <div className="text-[12px] text-zinc-400 py-1">
            Chưa có quyết định điều phối mới từ Leader.
          </div>
        );
      }
      return (
        <div className="space-y-1.5">
          {decisions.map((d, idx) => (
            <div
              key={`${d.ts}-${idx}`}
              className="text-[12px] px-2.5 py-1.5 rounded-[8px] bg-white/[0.03] border border-white/[0.06] text-zinc-300"
            >
              <span className="font-semibold text-indigo-300 uppercase text-[10.5px] tracking-wide">
                {d.decision || 'Quyết định'}
              </span>
              {d.reason && <span className="text-zinc-300"> — {String(d.reason).slice(0, 260)}</span>}
            </div>
          ))}
        </div>
      );
    }

    if (!run.finalSummary) {
      return (
        <div className="text-[12px] text-zinc-400 py-1">
          Báo cáo tổng kết của Leader sẽ hiển thị tại đây ngay khi đội hình hoàn tất nhiệm vụ.
        </div>
      );
    }
    return (
      <div
        className="ma-md-prose text-[12.5px] text-zinc-200 leading-relaxed"
        dangerouslySetInnerHTML={{ __html: renderSafeMd(run.finalSummary) }}
      />
    );
  };

  const renderTaskCard = (t: MaTask) => {
    const isRunning = t.status === 'running';
    const isDone = t.status === 'completed';
    const isFailed = t.status === 'failed' || t.status === 'cancelled';
    const isExpanded = !!expandedTasks[t.id];

    const hasDetails = !!(
      t.report ||
      t.verdict ||
      t.partial ||
      t.error ||
      (t.warnings && t.warnings.length)
    );

    const workerName = agentNameOf(tabState, t.agentId);
    const elapsedSec =
      isRunning && t.startedAt ? Math.max(0, Math.floor((nowTs - Number(t.startedAt)) / 1000)) : null;
    const hb = progMap[t.id];

    const metaBits: string[] = [];
    if (workerName) metaBits.push(workerName);
    if (t.deps && t.deps.length && !isRunning && !t.attempts) {
      metaBits.push(`↳ sau ${t.deps.join(', ')}`);
    } else if (t.deps && t.deps.length) {
      metaBits.push(`sau ${t.deps.join(', ')}`);
    }
    metaBits.push(t.attempts ? `lượt ${t.attempts}` : 'chờ giao');
    if (elapsedSec !== null) {
      let clockStr = `${elapsedSec}s`;
      if (hb?.idleSec) clockStr += ` · chờ ${hb.idleSec}s`;
      if (hb?.extendedCount) clockStr += ` · +${hb.extendedCount}`;
      metaBits.push(clockStr);
    }

    const renderListRow = (title: string, items?: string[]) => {
      if (!Array.isArray(items) || !items.length) return null;
      return (
        <div className="text-[11.5px] text-zinc-300 mt-1">
          <span className="text-zinc-400 font-medium">{title}: </span>
          <span className="font-mono text-[11px] text-zinc-300">{items.join(' · ')}</span>
        </div>
      );
    };

    return (
      <motion.div
        key={t.id}
        layout="position"
        initial={{ opacity: 0, y: 4 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.16 }}
        className={cn(
          'ma-task-card relative rounded-[10px] border transition-all duration-150 overflow-hidden',
          isRunning
            ? 'is-running'
            : isDone
            ? 'is-done'
            : isFailed
            ? 'is-failed'
            : 'is-queued'
        )}
      >
        {isRunning && (
          <span
            aria-hidden="true"
            className="absolute left-0 top-0 bottom-0 w-[3px] bg-gradient-to-b from-sky-400 via-indigo-400 to-fuchsia-500"
          />
        )}

        <div
          onClick={() => hasDetails && toggleTaskExpand(t.id)}
          className={cn(
            'px-3 py-2.5 flex items-start justify-between gap-3',
            hasDetails && 'cursor-pointer'
          )}
        >
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 min-w-0">
              <span className="ma-count-pill px-1.5 py-0.5 rounded-[5px] font-mono text-[11px] font-semibold shrink-0">
                {t.id}
              </span>
              <span className="text-[13px] font-medium text-zinc-100 truncate">
                {t.title}
              </span>
              {t.verdict && (
                <span
                  className={cn(
                    'px-1.5 py-0.5 rounded-[5px] text-[10px] font-mono font-semibold uppercase tracking-wider shrink-0 border',
                    String(t.verdict.verdict).toUpperCase() === 'PASS'
                      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                      : String(t.verdict.verdict).toUpperCase() === 'FAIL'
                      ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                      : 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                  )}
                >
                  {t.verdict.verdict}
                </span>
              )}
            </div>

            <div className="mt-1 text-[11.2px] text-zinc-400 font-mono truncate tabular-nums">
              {metaBits.join(' · ')}
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0 pt-0.5">
            {isRunning ? (
              <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-indigo-300">
                <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-pulse" />
                {TASK_LABEL[t.status] || t.status}
              </span>
            ) : isDone ? (
              <span className="inline-flex items-center gap-1 text-[11.5px] font-medium text-emerald-400">
                <CheckCircle2 className="w-3.5 h-3.5" />
                {TASK_LABEL[t.status] || t.status}
              </span>
            ) : isFailed ? (
              <span className="inline-flex items-center gap-1 text-[11.5px] font-medium text-rose-400">
                <XCircle className="w-3.5 h-3.5" />
                {TASK_LABEL[t.status] || t.status}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 text-[11.5px] text-zinc-400">
                <span className="w-1.5 h-1.5 rounded-full bg-zinc-500" />
                {TASK_LABEL[t.status] || t.status}
              </span>
            )}

            {hasDetails && (
              <span className="text-zinc-500 ml-0.5">
                {isExpanded ? (
                  <ChevronDown className="w-3.5 h-3.5" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5" />
                )}
              </span>
            )}
          </div>
        </div>

        <AnimatePresence initial={false}>
          {hasDetails && isExpanded && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.16 }}
              className="ma-task-drawer border-t border-white/[0.06] px-3 py-2.5 space-y-2"
            >
              {t.verdict?.summary && (
                <div className="text-[12px] text-zinc-200 bg-white/[0.03] px-2.5 py-1.5 rounded-[7px] border border-white/[0.06]">
                  <span className="font-semibold text-emerald-300">Tester: </span>
                  {t.verdict.summary}
                </div>
              )}

              {t.error && (
                <div className="text-[12px] text-rose-300 bg-rose-500/10 px-2.5 py-1.5 rounded-[7px] border border-rose-500/25">
                  {t.error}
                </div>
              )}

              {t.warnings && t.warnings.length > 0 && (
                <div className="text-[11.5px] text-amber-300 bg-amber-500/10 px-2.5 py-1.5 rounded-[7px] border border-amber-500/25 space-y-0.5">
                  {t.warnings.map((w, idx) => (
                    <div key={idx} className="flex items-start gap-1.5">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>{w}</span>
                    </div>
                  ))}
                </div>
              )}

              {t.report && (
                <div className="space-y-1">
                  {t.report.summary && (
                    <div
                      className="ma-md-prose text-[12px] text-zinc-200 leading-relaxed"
                      dangerouslySetInnerHTML={{ __html: renderSafeMd(t.report.summary) }}
                    />
                  )}
                  {renderListRow('Đã xem', t.report.files_or_areas_examined)}
                  {renderListRow('Đã sửa', t.report.changes_made)}
                  {renderListRow('Phát hiện', t.report.findings)}
                  {renderListRow('Bằng chứng', t.report.evidence)}
                  {renderListRow('Vướng mắc', t.report.blockers)}
                </div>
              )}

              {t.partial && (
                <div>
                  <div className="text-[11px] text-zinc-400 mb-1">Phần đang thực thi dở:</div>
                  <pre className="ma-code-pre text-[11px] font-mono text-zinc-300 border border-white/[0.07] rounded-[7px] p-2 max-h-40 overflow-auto whitespace-pre-wrap">
                    {t.partial}
                  </pre>
                </div>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </motion.div>
    );
  };

  const missingModelsCount = (tabState?.config?.agents || []).filter((a) => !a.model).length;
  const isIdleWelcome = !run && !tabState?.lastRun;

  const QUICK_LAUNCH_ITEMS = [
    {
      title: 'Khảo sát kiến trúc dự án',
      desc: 'Đọc toàn bộ mã nguồn, lập bản đồ module & luồng dữ liệu chính',
      prompt:
        'Khảo sát toàn bộ codebase này, lập sơ đồ kiến trúc các module chính và tổng hợp báo cáo chi tiết.',
      Icon: Box,
      icoCls: 'ma-ico-box-leader',
    },
    {
      title: 'Rà soát lỗi & tối ưu mã',
      desc: 'Phát hiện điểm nghẽn hiệu năng, tiềm ẩn bug & tự động vá sạch',
      prompt:
        'Đọc codebase này, tìm các lỗi tiềm ẩn dễ vỡ nhất cùng điểm nghẽn hiệu năng, sửa sạch và xác minh lại.',
      Icon: Code2,
      icoCls: 'ma-ico-box-worker',
    },
    {
      title: 'Phát triển tính năng mới',
      desc: 'Leader chia việc, Worker viết mã và Tester kiểm định đầu-cuối',
      prompt:
        'Thiết kế và triển khai hoàn chỉnh tính năng mới theo chuẩn kiến trúc hiện tại của dự án, kèm kiểm thử xác minh.',
      Icon: Layers,
      icoCls: 'ma-ico-box-indigo',
    },
    {
      title: 'Viết & chạy bộ kiểm thử',
      desc: 'Phủ unit test cho các luồng quan trọng và kiểm chứng PASS/FAIL',
      prompt:
        'Rà soát các luồng nghiệp vụ quan trọng chưa có test, viết bộ unit test đầy đủ và chạy kiểm chứng PASS/FAIL.',
      Icon: ClipboardCheck,
      icoCls: 'ma-ico-box-tester',
    },
  ];

  const completedTasksCount = tasks.filter((t) => t.status === 'completed').length;

  return (
    <div
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className="relative flex flex-col h-full min-h-0 bg-transparent"
    >
      {/* Header phẳng chuẩn Bento IDE cao đúng 38px đồng trục với cột Trái & Phải */}
      <div className="ma-bento-head flex items-center justify-between gap-2 px-3.5 h-[38px] shrink-0 select-none">
        <div className="flex items-center gap-2 min-w-0">
          <span className="ma-bento-title text-[12.5px] font-semibold tracking-tight truncate">
            Bảng điều phối trung tâm
          </span>
          {tasks.length > 0 && (
            <span className="ma-count-pill px-2 py-0.5 rounded-[5px] font-mono text-[10.5px] font-semibold tabular-nums shrink-0">
              {completedTasksCount}/{tasks.length} hoàn tất
            </span>
          )}
        </div>

        {showStreamTabs && (
          <div className="ma-seg-track flex items-center gap-0.5 p-0.5 rounded-[7px] shrink-0">
            {STREAM_TABS.map((tab) => {
              const active = streamTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setStreamTab(tab.id)}
                  className={cn(
                    'px-2.5 h-6 rounded-[5px] text-[11.2px] font-medium border-0 cursor-pointer transition-all',
                    active ? 'ma-seg-pill ma-seg-btn-active font-semibold' : 'ma-seg-btn-idle bg-transparent'
                  )}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Thanh tiến trình 3 pha nằm ngay dưới Header để giữ 3 cột luôn thẳng trục 38px */}
      <AnimatePresence>
        {running && autoMorph && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.18 }}
            className="ma-morph-stage-bar shrink-0 overflow-hidden"
          >
            <div className="ma-morph-stage-inner">
              {[
                { id: 'planning', label: '1. Leader lập kế hoạch' },
                { id: 'working', label: '2. Worker thực thi' },
                { id: 'testing', label: '3. Tester kiểm định' },
              ].map((st, idx) => {
                const order = { planning: 0, working: 1, testing: 2 } as Record<string, number>;
                const curIdx = order[liveStage] ?? 0;
                const stateCls = idx === curIdx ? 'is-active' : idx < curIdx ? 'is-done' : 'is-wait';
                return (
                  <React.Fragment key={st.id}>
                    <span className={`ma-stage-chip ${stateCls}`}>
                      <span className="ma-stage-dot" />
                      <span>{st.label}</span>
                    </span>
                    {idx < 2 && (
                      <span className="ma-stage-arrow" aria-hidden="true">
                        →
                      </span>
                    )}
                  </React.Fragment>
                );
              })}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Lớp phủ Kéo & Thả tệp/ảnh */}
      <AnimatePresence>
        {isDragging && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="ma-drop-veil absolute inset-3 z-50 rounded-xl border-2 border-dashed border-indigo-400/70 backdrop-blur-md flex flex-col items-center justify-center gap-2 pointer-events-none"
          >
            <div className="w-11 h-11 rounded-xl bg-indigo-500/20 border border-indigo-400/40 flex items-center justify-center text-indigo-300">
              <UploadCloud className="w-5 h-5" />
            </div>
            <div className="text-[13.5px] font-semibold text-zinc-100">
              Thả tệp mã nguồn hoặc hình ảnh để đính kèm cho Leader
            </div>
            <div className="text-[11.5px] text-zinc-400">
              Hỗ trợ file dự án, tài liệu và ảnh chụp màn hình (PNG, JPG, WEBP)
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Vùng thân trung tâm */}
      <div ref={scroll} className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-3.5 ma-scroll">
        {/* Thanh hiển thị Workspace đang liên kết — luôn thấy rõ tên & đường dẫn thư mục đích */}
        {tabState?.tab?.folder && (
          <div className="ma-sub-box flex items-center justify-between gap-2.5 px-3 py-2 rounded-[10px] text-[11.5px]">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-6 h-6 rounded-[6px] bg-indigo-500/12 border border-indigo-400/25 flex items-center justify-center text-indigo-400 shrink-0">
                <FolderOpen className="w-3.5 h-3.5" />
              </span>
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="text-zinc-400 shrink-0">Workspace:</span>
                  <span className="font-semibold text-zinc-100 truncate">
                    {tabState.tab.folder.split(/[\\/]/).filter(Boolean).pop() || tabState.tab.folder}
                  </span>
                  <span className="px-1.5 py-0.5 rounded-full text-[9.5px] font-semibold bg-emerald-500/12 text-emerald-400 border border-emerald-500/25 shrink-0">
                    Đầu ra tại đây
                  </span>
                </div>
                <div
                  className="font-mono text-[10.5px] text-zinc-500 truncate"
                  title={tabState.tab.folder}
                >
                  {tabState.tab.folder}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => window.freePi?.showInFolder?.(tabState.tab.folder)}
                title="Mở thư mục Workspace trong Explorer"
                className="ma-head-action h-6 px-2 rounded-[6px] text-[11px] font-medium cursor-pointer"
              >
                Mở
              </button>
              {!running && (
                <button
                  type="button"
                  onClick={() => document.getElementById('crumb')?.click()}
                  title="Chọn hoặc liên kết sang thư mục Workspace khác"
                  className="ma-head-action h-6 px-2 rounded-[6px] text-[11px] font-medium cursor-pointer"
                >
                  Đổi folder
                </button>
              )}
            </div>
          </div>
        )}

        {/* Thanh cảnh báo cấu hình model (1 dòng gọn sắc nét) */}
        {tabState && !tabState.valid && (
          <div className="ma-warn-strip flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-[10px] text-[12px]">
            <div className="flex items-center gap-2 min-w-0 font-medium">
              <AlertTriangle className="w-4 h-4 shrink-0 text-amber-400" />
              <span className="truncate">
                {missingModelsCount > 0
                  ? `${missingModelsCount} Agent trong đội hình chưa được gán model thực thi`
                  : (tabState.errors || []).map((e) => e.message).slice(0, 2).join(' · ') ||
                    'Chưa hoàn tất cấu hình model cho đội hình'}
              </span>
            </div>
            <button
              type="button"
              onClick={() => window.FP?.openMaConfig?.()}
              className="inline-flex items-center gap-1 font-semibold text-amber-400 hover:text-amber-300 bg-transparent border-0 p-0 cursor-pointer shrink-0 transition-colors"
            >
              <span>Thiết lập ngay</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* TRẠNG THÁI A: MÀN HÌNH KHỞI TẠO BENTO IDE SẮC NÉT */}
        {isIdleWelcome ? (
          <div className="space-y-4 pt-1 select-none">
            <div>
              <h2 className="ma-hero-heading text-[18px] font-bold tracking-tight m-0 leading-snug">
                Giao nhiệm vụ cho Đội hình Multi-Agent
              </h2>
              <p className="text-[12.5px] text-zinc-400 mt-1 mb-0 leading-relaxed">
                Mô tả mục tiêu kỹ thuật bên dưới — Leader tự động phân rã công việc, điều phối Worker thực thi và giao Tester kiểm chứng độc lập.
              </p>
            </div>

            {/* Quy trình phối hợp 3 bước dạng Bento ngang rõ vai trò */}
            <div className="grid grid-cols-3 gap-2">
              {[
                {
                  step: '01 · LEADER',
                  title: 'Lập kế hoạch',
                  Icon: Crown,
                  cls: 'ma-ico-box-leader',
                },
                {
                  step: '02 · WORKER',
                  title: 'Viết mã & tool',
                  Icon: Code2,
                  cls: 'ma-ico-box-worker',
                },
                {
                  step: '03 · TESTER',
                  title: 'Kiểm định độc lập',
                  Icon: ShieldCheck,
                  cls: 'ma-ico-box-tester',
                },
              ].map(({ step, title, Icon, cls }) => (
                <div
                  key={step}
                  className="ma-pipeline-step rounded-[10px] px-3 py-2.5 flex items-center gap-2.5"
                >
                  <span
                    className={cn(
                      'w-7 h-7 rounded-[7px] border flex items-center justify-center shrink-0',
                      cls
                    )}
                  >
                    <Icon className="w-3.5 h-3.5" />
                  </span>
                  <div className="min-w-0">
                    <div className="font-mono text-[9.5px] font-semibold tracking-wider text-zinc-400">
                      {step}
                    </div>
                    <div className="text-[11.8px] font-semibold text-zinc-100 truncate mt-0.5">
                      {title}
                    </div>
                  </div>
                </div>
              ))}
            </div>

            {/* Lưới 2x2 mẫu tác vụ chuẩn Pro IDE */}
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 mb-2">
                Mẫu nhiệm vụ khởi động nhanh
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {QUICK_LAUNCH_ITEMS.map(({ title, desc, prompt, Icon, icoCls }) => (
                  <button
                    key={title}
                    type="button"
                    onClick={() => {
                      if (!activeTabId) return;
                      setGoalDraft(activeTabId, prompt);
                      textareaRef.current?.focus();
                    }}
                    className="ma-quick-card group flex items-start justify-between gap-2.5 p-3 rounded-[10px] text-left cursor-pointer transition-all"
                  >
                    <div className="flex items-start gap-2.5 min-w-0">
                      <span
                        className={cn(
                          'w-8 h-8 rounded-[8px] border flex items-center justify-center shrink-0 mt-0.5',
                          icoCls
                        )}
                      >
                        <Icon className="w-4 h-4" />
                      </span>
                      <div className="min-w-0">
                        <div className="text-[12.8px] font-semibold text-zinc-100 truncate">
                          {title}
                        </div>
                        <div className="text-[11.3px] text-zinc-400 line-clamp-2 mt-0.5 leading-snug">
                          {desc}
                        </div>
                      </div>
                    </div>
                    <ArrowUpRight className="w-3.5 h-3.5 text-zinc-500 group-hover:text-zinc-200 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-all shrink-0 mt-0.5" />
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : isPreTaskStopped && run && diag ? (
          /* TRẠNG THÁI B: THẺ CHẨN ĐOÁN & THỬ LẠI DUY NHẤT KHI DỪNG/LỖI TRƯỚC KHI CÓ TASK (KHỬ SẠCH 3 HỘP LẶP!) */
          <div className="space-y-3 pt-1">
            <div
              className={cn(
                'ma-diag-card rounded-xl p-4 space-y-3 border',
                diag.isUserStopped
                  ? 'is-neutral'
                  : diag.isTransient
                  ? 'is-amber'
                  : 'is-rose'
              )}
            >
              <div className="flex items-start gap-3">
                <span
                  className={cn(
                    'w-8 h-8 rounded-[8px] border flex items-center justify-center shrink-0 mt-0.5',
                    diag.isUserStopped
                      ? 'bg-white/[0.05] border-white/[0.12] text-zinc-300'
                      : diag.isTransient
                      ? 'bg-amber-500/15 border-amber-400/35 text-amber-400'
                      : 'bg-rose-500/15 border-rose-400/35 text-rose-400'
                  )}
                >
                  <AlertTriangle className="w-4 h-4" />
                </span>

                <div className="min-w-0 flex-1">
                  <div className="text-[13.5px] font-semibold text-zinc-100 leading-snug">
                    {diag.title}
                  </div>
                  <div className="text-[12.2px] text-zinc-300 mt-1 leading-relaxed">
                    {diag.summary}
                  </div>
                  <div className="font-mono text-[11px] text-zinc-400 mt-2">
                    {diag.meta}
                  </div>
                </div>
              </div>

              {run.goal && (
                <div className="ma-sub-box rounded-[9px] px-3 py-2">
                  <div className="text-[10.5px] font-semibold uppercase tracking-wider text-zinc-400">
                    Yêu cầu đã gửi
                  </div>
                  <div className="text-[12.8px] font-medium text-zinc-100 mt-0.5 break-words">
                    {run.goal}
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <button
                  type="button"
                  onClick={handleRetryRun}
                  className="ma-aurora-run-btn inline-flex items-center gap-1.5 h-8 px-3.5 rounded-[8px] text-[12px] font-semibold cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Thử chạy lại</span>
                </button>

                <button
                  type="button"
                  onClick={() => window.FP?.openMaConfig?.()}
                  className="ma-head-action inline-flex items-center gap-1.5 h-8 px-3 rounded-[8px] text-[12px] font-medium cursor-pointer"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  <span>Đổi model</span>
                </button>

                {run.logFile && (
                  <button
                    type="button"
                    onClick={() => handleOpenLog(run.logFile)}
                    className="ma-head-action inline-flex items-center gap-1.5 h-8 px-3 rounded-[8px] text-[12px] font-medium cursor-pointer ml-auto"
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                    <span>Mở log</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        ) : (
          /* TRẠNG THÁI C: ĐANG ĐIỀU PHỐI / CÓ TASK / ĐÃ HOÀN TẤT */
          <div className="space-y-3">
            {/* Banner chẩn đoán gọn khi dừng giữa chừng (sau khi đã có task) */}
            {run && diag && !isPreTaskStopped && (
              <div
                className={cn(
                  'ma-diag-card rounded-[10px] px-3.5 py-2.5 border flex items-start justify-between gap-3',
                  diag.isUserStopped
                    ? 'is-neutral'
                    : diag.isTransient
                    ? 'is-amber'
                    : 'is-rose'
                )}
              >
                <div className="min-w-0 flex-1">
                  <div className="text-[12.5px] font-semibold text-zinc-100">{diag.title}</div>
                  <div className="text-[11.8px] text-zinc-300 mt-0.5">{diag.summary}</div>
                  <div className="font-mono text-[10.8px] text-zinc-400 mt-1">{diag.meta}</div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={handleRetryRun}
                    className="ma-head-action inline-flex items-center gap-1 h-7 px-2.5 rounded-[7px] text-[11.5px] font-medium cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>Chạy lại</span>
                  </button>
                  {run.logFile && (
                    <button
                      type="button"
                      onClick={() => handleOpenLog(run.logFile)}
                      className="ma-head-action inline-flex items-center gap-1 h-7 px-2.5 rounded-[7px] text-[11.5px] font-medium cursor-pointer"
                    >
                      <FolderOpen className="w-3 h-3" />
                      <span>Log</span>
                    </button>
                  )}
                </div>
              </div>
            )}

            {!run && tabState?.lastRun && (
              <div className="ma-sub-box px-3.5 py-2 rounded-[10px] text-[11.5px] text-zinc-400 flex items-center justify-between gap-2">
                <span>
                  Phiên gần nhất: <b className="text-zinc-200">{RUN_LABEL[tabState.lastRun.status || ''] || tabState.lastRun.status}</b>
                  {tabState.lastRun.endReason
                    ? ` · ${END_LABEL[tabState.lastRun.endReason] || tabState.lastRun.endReason}`
                    : ''}
                </span>
              </div>
            )}

            {/* Thẻ mục tiêu nhiệm vụ gọn sắc nét */}
            {(run?.goal || tabState?.lastRun?.goal) && (
              <div className="ma-sub-box px-3.5 py-2.5 rounded-[10px] flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="text-[10.5px] font-semibold uppercase tracking-wider text-indigo-400">
                    Mục tiêu phiên
                  </div>
                  <div className="text-[13px] font-medium text-zinc-100 leading-relaxed break-words mt-0.5">
                    {run?.goal || tabState?.lastRun?.goal}
                  </div>
                </div>
                {run && (
                  <span
                    className={cn(
                      'shrink-0 px-2 py-0.5 rounded-[6px] text-[10.8px] font-semibold border',
                      running
                        ? 'bg-indigo-500/15 text-indigo-200 border-indigo-400/30'
                        : run.status === 'finished'
                        ? 'bg-emerald-500/15 text-emerald-300 border-emerald-400/30'
                        : 'bg-white/[0.05] text-zinc-300 border-white/[0.1]'
                    )}
                  >
                    {RUN_LABEL[run.status] || run.status}
                  </span>
                )}
              </div>
            )}

            {!run && activeTabId && tabState?.lastRun && (
              <ProjectResults
                id={activeTabId}
                key={key}
                run={{
                  runId: tabState.lastRun.runId || '',
                  folder: tabState.tab.folder,
                  files: tabState.projectFiles,
                  status: tabState.lastRun.status === 'finished' ? 'finished' : 'stopped',
                  finalSummary: tabState.lastRun.finalSummary,
                  goal: tabState.lastRun.goal,
                }}
              />
            )}
            {run && activeTabId && <ProjectResults key={key} id={activeTabId} run={run} />}

            {/* Khung nội dung Leader Stream */}
            {run && (
              <section className="ma-sub-box rounded-[10px] px-3.5 py-3">
                <div className="text-[10.5px] font-semibold uppercase tracking-wider text-zinc-400 mb-1.5">
                  {streamTab === 'plan'
                    ? 'Kế hoạch điều phối từ Leader'
                    : streamTab === 'decision'
                    ? 'Nhật ký quyết định của Leader'
                    : 'Kết luận tổng hợp'}
                </div>
                {renderLeaderStreamContent()}
              </section>
            )}

            {/* Danh sách hạng mục công việc */}
            {tasks.length > 0 && (
              <section className="space-y-1.5">
                <div className="flex items-center justify-between px-0.5">
                  <span className="text-[11.5px] font-semibold uppercase tracking-wider text-zinc-400">
                    Danh sách công việc ({tasks.length})
                  </span>
                </div>
                <div className="space-y-1.5">{tasks.map(renderTaskCard)}</div>
              </section>
            )}
          </div>
        )}
      </div>

      {/* Khung soạn nhiệm vụ dưới đáy + Viền Cầu vồng Aurora sắc nét + Nút Dừng IDE vuông bo góc */}
      <div className="relative px-4 pb-3.5 pt-2 border-t border-white/[0.05] shrink-0">
        <AnimatePresence>
          {mentionOpen && (
            <motion.div
              initial={{ opacity: 0, y: 6, scale: 0.985 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 6, scale: 0.985 }}
              transition={{ duration: 0.14 }}
              className="ma-bento-panel absolute left-4 right-4 bottom-[calc(100%-4px)] z-40 rounded-xl shadow-[0_20px_50px_rgba(0,0,0,0.5)] overflow-hidden"
            >
              <div className="flex items-center gap-2 px-3 py-2 border-b border-white/[0.08]">
                <Search className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                <input
                  ref={mentionInputRef}
                  type="text"
                  value={mentionQuery}
                  onChange={(e) => setMentionQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.preventDefault();
                      setMentionOpen(false);
                      textareaRef.current?.focus();
                    } else if (e.key === 'ArrowDown') {
                      e.preventDefault();
                      setMentionIdx((i) =>
                        filteredMentions.length ? (i + 1) % filteredMentions.length : 0
                      );
                    } else if (e.key === 'ArrowUp') {
                      e.preventDefault();
                      setMentionIdx((i) =>
                        filteredMentions.length
                          ? (i - 1 + filteredMentions.length) % filteredMentions.length
                          : 0
                      );
                    } else if (e.key === 'Enter' && filteredMentions[mentionIdx]) {
                      e.preventDefault();
                      handleSelectMentionFile(filteredMentions[mentionIdx]);
                    }
                  }}
                  placeholder="Tìm tệp trong dự án để gắn cho Leader… (↑↓ chọn · Enter đính kèm)"
                  className="flex-1 bg-transparent border-0 outline-none text-[12.5px] text-zinc-100 placeholder:text-zinc-500 font-sans"
                />
                <button
                  type="button"
                  onClick={() => setMentionOpen(false)}
                  className="p-0.5 rounded text-zinc-400 hover:text-zinc-100 bg-transparent border-0 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="max-h-52 overflow-y-auto p-1.5 ma-scroll">
                {mentionLoading ? (
                  <div className="py-4 text-center text-[12px] text-zinc-400">
                    Đang quét danh sách tệp dự án…
                  </div>
                ) : !filteredMentions.length ? (
                  <div className="py-4 text-center text-[12px] text-zinc-400">
                    Không tìm thấy tệp phù hợp trong thư mục hiện tại.
                  </div>
                ) : (
                  filteredMentions.map((f, idx) => (
                    <button
                      key={f.path}
                      type="button"
                      onClick={() => handleSelectMentionFile(f)}
                      onMouseEnter={() => setMentionIdx(idx)}
                      className={cn(
                        'w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left text-[12px] border-0 cursor-pointer transition-colors',
                        idx === mentionIdx
                          ? 'bg-indigo-500/20 text-zinc-100'
                          : 'bg-transparent text-zinc-300 hover:bg-white/[0.05]'
                      )}
                    >
                      <FileCode2 className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                      <span className="font-semibold truncate max-w-[46%]">{f.name}</span>
                      <span className="ml-auto font-mono text-[10.5px] text-zinc-500 truncate max-w-[50%]">
                        {f.rel}
                      </span>
                    </button>
                  ))
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        <div className={cn('ma-aurora-composer px-3.5 pt-2.5 pb-2', running && 'opacity-95')}>
          {stagedAtts.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pb-2">
              {stagedAtts.map((att) => (
                <div
                  key={att.uid}
                  className="inline-flex items-center gap-1.5 pl-2 pr-1 py-1 rounded-[7px] bg-white/[0.055] border border-white/[0.11] max-w-[230px]"
                >
                  {att.kind === 'image' && att.dataUrl ? (
                    <img
                      src={att.dataUrl}
                      alt={att.name}
                      onClick={() => zoomImage(att.dataUrl)}
                      title="Bấm để phóng to ảnh"
                      className="w-5 h-5 rounded object-cover cursor-zoom-in border border-white/[0.12] shrink-0"
                    />
                  ) : (
                    <FileCode2 className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                  )}
                  <div className="min-w-0 flex flex-col leading-tight">
                    <span className="text-[11px] font-semibold text-zinc-100 truncate">
                      {att.rel || att.name}
                    </span>
                    {att.size ? (
                      <span className="text-[9.5px] font-mono text-zinc-400">
                        {fmtSize(att.size)}
                      </span>
                    ) : null}
                  </div>
                  {!running && activeTabId && (
                    <button
                      type="button"
                      onClick={() => removeAttachment(activeTabId, att.uid)}
                      title="Gỡ tệp này"
                      className="w-4 h-4 rounded flex items-center justify-center text-zinc-400 hover:text-rose-400 hover:bg-rose-500/15 bg-transparent border-0 cursor-pointer shrink-0 ml-0.5"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

          <textarea
            id="maReactGoalInput"
            ref={textareaRef}
            rows={1}
            readOnly={running}
            value={goalValue}
            onChange={handleGoalChange}
            onKeyDown={handleGoalKeyDown}
            onPaste={handlePaste}
            placeholder="Nhập nhiệm vụ cho Leader, dán ảnh (Ctrl+V) hoặc gõ @ để gắn tệp dự án…"
            className="w-full resize-none bg-transparent border-0 outline-none text-[13.5px] leading-relaxed text-zinc-100 placeholder:text-zinc-500 font-sans p-0 ma-scroll"
          />

          {tabState?.responseStyle ? (
            <div className="flex items-center gap-2 flex-wrap rounded-[8px] bg-ma-accent-bg border border-violet-400/25 text-ma-accent-text px-2.5 py-1.5 text-[11.3px] mt-1.5">
              <Sparkles size={12.5} className="shrink-0 text-violet-400" />
              <span className="font-medium">
                Phong cách cả đội (Leader · Worker · Tester): <strong>{tabState.responseStyle.name}</strong>
              </span>
              {!running && activeTabId && (
                <div className="flex items-center gap-2 ml-auto">
                  <button
                    type="button"
                    onClick={() => (window as any).FP?.openJailbreak?.()}
                    className="underline cursor-pointer hover:opacity-80"
                  >
                    Đổi
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      const result = await window.freePi.maResponseStyle(activeTabId, null);
                      if (result?.ok) await window.FP.maLoad(activeTabId);
                      else window.FP.toast(result?.error || 'Không bỏ được mẫu.');
                    }}
                    className="underline cursor-pointer hover:opacity-80"
                  >
                    Bỏ mẫu
                  </button>
                </div>
              )}
            </div>
          ) : (tabState && activeTabId && (
            <div className="flex items-center justify-between gap-2 flex-wrap mt-1.5">
              <label className="flex items-center gap-2 text-[11.2px] text-zinc-400 cursor-pointer">
                <input type="checkbox" checked={tabState.autoResponseStyle !== false} disabled={running}
                  onChange={async e => {
                    const result = await window.freePi.maAutoResponseStyle(activeTabId, e.target.checked);
                    if (result?.ok) await window.FP.maLoad(activeTabId);
                    else window.FP.toast(result?.error || 'Không đổi được chế độ chọn mẫu.');
                  }}
                />
                Tự chọn tệp phong cách theo từng model
              </label>
              {!running && (
                <button
                  type="button"
                  onClick={() => (window as any).FP?.openJailbreak?.()}
                  className="inline-flex items-center gap-1 text-[11.2px] text-ma-accent-text hover:opacity-80 underline cursor-pointer"
                >
                  <Sparkles size={11.5} />
                  Chọn 1 phong cách cho cả đội
                </button>
              )}
            </div>
          ))}

          <div className="mt-2 pt-1.5 border-t border-white/[0.05] flex flex-wrap items-center justify-between gap-2 select-none">
            <div className="flex items-center gap-1 flex-wrap">
              <button
                type="button"
                disabled={running}
                onClick={() => handlePickFiles('all')}
                title="Đính kèm tệp mã nguồn hoặc tài liệu"
                className="ma-comp-tool inline-flex items-center gap-1.5 h-7 px-2 rounded-[6px] text-[11.5px] font-medium disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors"
              >
                <Paperclip className="w-3.5 h-3.5" />
                <span>Tệp</span>
              </button>

              <button
                type="button"
                disabled={running}
                onClick={() => handlePickFiles('image')}
                title="Đính kèm hình ảnh hoặc dán ảnh chụp màn hình (Ctrl+V)"
                className="ma-comp-tool inline-flex items-center gap-1.5 h-7 px-2 rounded-[6px] text-[11.5px] font-medium disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors"
              >
                <ImageIcon className="w-3.5 h-3.5" />
                <span>Ảnh</span>
              </button>

              <button
                type="button"
                disabled={running}
                onClick={() => (mentionOpen ? setMentionOpen(false) : openMentionPicker(true))}
                title="Chọn tệp mã nguồn trong thư mục dự án (@)"
                className={cn(
                  'ma-comp-tool inline-flex items-center gap-1.5 h-7 px-2 rounded-[6px] text-[11.5px] font-medium disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors',
                  mentionOpen && 'is-active'
                )}
              >
                <AtSign className="w-3.5 h-3.5" />
                <span>Ngữ cảnh</span>
              </button>

              {!running && (
                <label
                  title="Chỉ bật nếu bạn muốn tạo thêm 1 thư mục con mới bên trong Workspace hiện tại"
                  className="inline-flex items-center gap-1.5 h-7 px-2 rounded-[6px] text-[11.2px] text-zinc-400 hover:text-zinc-200 cursor-pointer ml-0.5"
                >
                  <input
                    id="maNewProject"
                    type="checkbox"
                    checked={separate}
                    onChange={(e) => setChoice({ key, value: e.target.checked })}
                  />
                  <span>Tạo thư mục con riêng</span>
                </label>
              )}
            </div>

            <div className="flex items-center gap-2.5 ml-auto">
              <span className="hidden md:inline text-[10.8px] text-zinc-500">
                {running ? 'Đang điều phối…' : 'Enter chạy · Shift+Enter xuống dòng'}
              </span>

              {running ? (
                <button
                  type="button"
                  onClick={handleRunClick}
                  title="Dừng phiên Multi-Agent đang chạy"
                  aria-label="Dừng phiên đang chạy"
                  className="ma-ide-stop-btn inline-flex items-center gap-[7px] h-[32px] pl-[7px] pr-[11px] rounded-[9.5px] text-[12px] font-semibold cursor-pointer shrink-0"
                >
                  <span className="ma-stop-key" aria-hidden="true">
                    <svg viewBox="0 0 24 24" width="9" height="9" fill="currentColor">
                      <rect x="4" y="4" width="16" height="16" rx="3.4" />
                    </svg>
                  </span>
                  <span>Dừng</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleRunClick}
                  className="ma-aurora-run-btn inline-flex items-center gap-1.5 h-[32px] px-4 rounded-[9.5px] text-[12px] font-semibold cursor-pointer transition-all shrink-0"
                >
                  <Play className="w-3 h-3 fill-current" />
                  <span>Chạy</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
