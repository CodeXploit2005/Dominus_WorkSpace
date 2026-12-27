import type { MaEvent, MaRunState, MaTabState } from './types';

export const ROLE_LABEL: Record<string, string> = {
  leader: 'Leader',
  worker: 'Worker',
  tester: 'Tester',
};

export const RUN_LABEL: Record<string, string> = {
  idle: 'Sẵn sàng',
  planning: 'Đang lập kế hoạch',
  running: 'Đang chạy',
  finished: 'Hoàn tất',
  stopped: 'Đã dừng',
  failed: 'Lỗi',
};

export const TASK_LABEL: Record<string, string> = {
  queued: 'Chờ',
  running: 'Đang làm',
  waiting: 'Chờ duyệt',
  completed: 'Hoàn tất',
  failed: 'Thất bại',
  cancelled: 'Đã huỷ',
};

export const EV_LABEL: Record<string, string> = {
  run_start: 'Khởi tạo phiên',
  plan: 'Leader lập kế hoạch',
  task_queued: 'Xếp hàng công việc',
  task_start: 'Phân công thực thi',
  task_report: 'Báo cáo từ Worker',
  agent_error: 'Cảnh báo / Lỗi Agent',
  agent_turn: 'Hoàn tất lượt gọi',
  ma_compacted: 'Nén ngữ cảnh',
  task_progress: 'Đang tiến triển',
  rescue: 'Nhắc trả báo cáo',
  test_start: 'Giao Tester kiểm định',
  test_done: 'Tester hoàn tất',
  verdict: 'Kết luận kiểm định',
  decision: 'Quyết định điều phối',
  retry: 'Yêu cầu thực hiện lại',
  limit_hit: 'Chạm ngưỡng giới hạn',
  agent_boot: 'Khởi động Agent',
  agent_exit: 'Agent kết thúc',
  agent_busy_queued: 'Chờ đến lượt xử lý',
  report_batched: 'Gộp báo cáo',
  report_id_mismatch: 'Đối chiếu mã báo cáo',
  idle_warning: 'Sắp chạm hạn chờ',
  extend: 'Gia hạn thời gian',
  max_task_hit: 'Chạm trần thời gian task',
  idle_timeout_hit: 'Quá hạn chờ phản hồi',
  model_verify: 'Xác thực model',
  ui_blocked: 'Giao diện đang bận',
  prompt_retry: 'Thử gửi lại yêu cầu',
  session_repin: 'Đồng bộ lại phiên',
  leader_switch: 'Chuyển sang Leader dự phòng',
  leader_switch_back: 'Quay lại Leader chính',
  run_end: 'Kết thúc phiên',
  cancelled: 'Đã dừng phiên',
};

export const END_LABEL: Record<string, string> = {
  finish: 'Leader kết luận hoàn tất',
  cancelled: 'Người dùng dừng',
  limit_time: 'Hết thời gian cho phép',
  limit_time_done: 'Đạt mục tiêu — dừng vì hết thời gian chờ task còn lại',
  limit_rounds: 'Hết số vòng điều phối',
  tester_error: 'Tester chưa xác minh được kết quả', no_progress: 'Không còn việc nào chạy được',
  finish_pending: 'Leader kết luận khi còn task chưa xong',
  plan_invalid: 'Leader không tạo được kế hoạch hợp lệ',
  decision_invalid: 'Leader không ra được quyết định hợp lệ',
  stream_broken: 'Kết nối bị ngắt khi Leader lập kế hoạch',
  idle_timeout: 'Hết thời gian chờ dữ liệu từ model',
  network: 'Không kết nối được với model khi lập kế hoạch',
  leader_failover_limit: 'Chuyển Leader quá số lần cho phép',
  config_invalid: 'Cấu hình không hợp lệ',
  no_goal: 'Chưa có nhiệm vụ',
  error: 'Lỗi không mong đợi',
};

export const STREAM_SUGGEST = [
  'Đọc codebase này, tìm 3 lỗi dễ vỡ nhất rồi sửa và chạy test.',
  'Viết module xử lý dữ liệu kèm unit test và CLI đọc stdin.',
  'Dọn dead code và tối ưu hiệu năng nhưng giữ nguyên hành vi cũ.',
];

export const IMPORTANT_HIDDEN = new Set([
  'task_progress',
  'agent_turn',
  'agent_busy_queued',
  'model_verify',
  'session_repin',
]);

const ERR_CODE_VI: Record<string, string> = {
  queue_full: 'Hàng đợi đầy (503)',
  rate_limit: 'Giới hạn tần suất (429)',
  overloaded: 'Máy chủ quá tải',
  idle_timeout: 'Quá hạn chờ',
  max_task: 'Vượt trần thời gian',
  network: 'Lỗi kết nối mạng',
  stream_broken: 'Ngắt luồng dữ liệu',
  no_token: 'Thiếu khoá API',
  no_model: 'Chưa chọn model',
  model_not_in_catalog: 'Model không khả dụng',
};

export function eventLabelOf(type?: string): string {
  if (!type) return 'Sự kiện';
  if (EV_LABEL[type]) return EV_LABEL[type];
  return type
    .replace(/_/g, ' ')
    .replace(/^\w/, (c) => c.toUpperCase());
}

export function fmtDur(sec: number | null | undefined): string {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h
    ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
    : `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

export function agentNameOf(st: MaTabState | null, id?: string): string {
  if (!id || !st) return '';
  const hit = (st.config?.agents || []).find((a) => a.id === id);
  return hit ? hit.name || hit.id : '';
}

export function describeEvent(e: MaEvent): string {
  switch (e.type) {
    case 'run_start':
      return `${(e.agents || []).length} agent · ${e.mode === 'fake' ? 'giả lập' : 'thật'}`;
    case 'plan':
      return `${(e.tasks || []).length} task${e.usedBackup ? ' · Leader phụ' : ''}`;
    case 'task_queued':
      return `${e.title || ''}${e.attempt ? ` (lượt ${e.attempt})` : ''}`;
    case 'task_start':
      return `${e.taskId ? e.taskId + ' ' : ''}${e.title ? '· ' + e.title + ' ' : ''}(lượt ${e.attempt || 1})`;
    case 'task_report':
      return e.error ? `${e.code ? `[${e.code}] ` : ''}${e.error}` : `worker: ${e.status || 'xong'}`;
    case 'verdict':
      return `${e.verdict || ''}${e.summary ? ' — ' + e.summary : ''}`;
    case 'decision':
      return `${e.decision || ''}${e.reason ? ' — ' + e.reason : ''}`;
    case 'retry':
      return e.instruction || '';
    case 'limit_hit':
      return `${e.reason || ''} ${e.detail || ''}`.trim();
    case 'agent_error': {
      const codeTag = e.code ? ERR_CODE_VI[String(e.code)] || String(e.code) : '';
      const rawErr = String(e.error || '')
        .replace(/:\s*The service is busy and the admission queue is full\.?\s*Please retry shortly\.?/i, '')
        .trim();
      if (codeTag && rawErr.toLowerCase().includes('503') && String(e.code) === 'queue_full') {
        return rawErr;
      }
      return `${codeTag ? `${codeTag} · ` : ''}${rawErr}`;
    }
    case 'agent_turn': {
      const sec = ((Number(e.ms) || 0) / 1000).toFixed(1);
      const bits = [`${sec}s`];
      if (e.toolCalls) bits.push(`${e.toolCalls} lệnh công cụ`);
      if (e.completionTokens) bits.push(`${e.completionTokens} token`);
      return bits.join(' · ');
    }
    case 'ma_compacted':
      return `lược bỏ ${e.dropped || 0} tin cũ · ${e.tokensBefore || 0} → ${e.tokensAfter || 0} token`;
    case 'task_progress':
      return `đã ${e.elapsedSec || 0}s · im ${e.idleSec || 0}s${e.extendedCount ? ` · gia hạn ${e.extendedCount}` : ''}`;
    case 'idle_warning':
      return `im ${e.idleSec || 0}s — sắp nhắc trả báo cáo`;
    case 'extend':
      return `đã ${e.elapsedSec || 0}s · gia hạn lần ${e.extendedCount || 0}`;
    case 'max_task_hit':
      return `đã ${e.elapsedSec || 0}s — dừng task`;
    case 'idle_timeout_hit':
      return `im ${e.idleSec || 0}s — dừng agent`;
    case 'agent_busy_queued':
      return `chờ ${e.waitMs ? Math.round(e.waitMs / 1000) + 's · ' : ''}${e.count || 1} việc`;
    case 'report_batched':
      return `${e.count || 0} báo cáo trong 1 lượt`;
    case 'report_id_mismatch':
      return `muốn ${e.expect || '?'} nhưng báo cáo ghi ${e.got || '?'}`;
    case 'model_verify':
      return `${e.model || ''}${e.ok ? '' : ` — thực tế: ${e.actual || '?'}`}`;
    case 'ui_blocked':
      return `${e.what || 'modal'} đang mở — không gửi được`;
    case 'prompt_retry':
      return `lần ${e.attempt || 1}${e.what ? ' · ' + e.what : ''}`;
    case 'session_repin':
      return `ghim lại phiên ${String(e.sessionId || '').slice(0, 8)}`;
    case 'rescue':
      return `nhắc trả báo cáo sau ${e.elapsedSec || 0}s (im ${e.idleSec || 0}s)`;
    case 'leader_switch':
      return `sang Leader phụ · ${e.reason || ''}${e.queue ? ' (hàng đợi/503)' : ''}`;
    case 'leader_switch_back':
      return `quay lại Leader chính · ${e.reason || ''}`;
    case 'run_end':
      return `${END_LABEL[e.reason] || e.reason || ''}${e.summary ? ' — ' + String(e.summary).slice(0, 120) : ''}`;
    case 'cancelled':
      return e.reason || '';
    default:
      return '';
  }
}

export interface RunDiagnosticInfo {
  title: string;
  summary: string;
  meta: string;
  isTransient: boolean;
  isUserStopped: boolean;
  preTaskStop: boolean;
}

export function formatRunDiagnostic(run: MaRunState): RunDiagnosticInfo {
  const tasks = run.tasks || [];
  const evs = run.events || [];
  const secs = run.startedAt
    ? Math.max(0, Math.round(((run.endedAt || Date.now()) - run.startedAt) / 1000))
    : 0;
  const hadTaskActivity =
    tasks.some((t) => t.attempts || t.status === 'completed') ||
    evs.some((e) => e.type === 'task_start');
  const preTaskStop = tasks.length === 0 && !hadTaskActivity;

  const endLabel = END_LABEL[run.endReason || ''] || run.endReason || 'Phiên đã dừng';
  let rawErr = String(run.error || '').trim();

  // Khử trùng lặp khi run.error đã bắt đầu bằng chính câu END_LABEL (ví dụ plan_invalid)
  if (rawErr && endLabel) {
    const normLabel = endLabel.toLowerCase();
    const normErr = rawErr.toLowerCase();
    if (normErr.startsWith(normLabel)) {
      rawErr = rawErr.slice(endLabel.length).replace(/^[\s:—–-]+/, '').trim();
    }
  }

  // Làm gọn thông báo tiếng Anh thừa từ upstream 503/429
  rawErr = rawErr
    .replace(/:\s*The service is busy and the admission queue is full\.?\s*Please retry shortly\.?/i, '')
    .trim();

  const combined = `${run.endReason || ''} ${run.error || ''}`.toLowerCase();
  const is503 =
    combined.includes('503') ||
    combined.includes('queue_full') ||
    combined.includes('hàng đợi đầy') ||
    combined.includes('admission queue');
  const is429 = combined.includes('429') || combined.includes('rate_limit') || combined.includes('quá nhiều yêu cầu');
  const isUserStopped = run.endReason === 'cancelled' || run.status === 'stopped' && !run.error;

  const metaBits: string[] = [];
  if (preTaskStop) {
    metaBits.push('Chưa có công việc nào chạy');
  } else {
    const doneCnt = tasks.filter((t) => t.status === 'completed').length;
    metaBits.push(`Đã hoàn tất ${doneCnt}/${tasks.length} công việc`);
  }
  metaBits.push(`Thời lượng ${secs}s`);

  if (isUserStopped) {
    return {
      title: 'Đã dừng phiên điều phối theo yêu cầu',
      summary: rawErr || 'Bạn có thể chỉnh sửa lại yêu cầu bên dưới hoặc bấm Chạy để tiếp tục phiên mới.',
      meta: metaBits.join(' · '),
      isTransient: false,
      isUserStopped: true,
      preTaskStop,
    };
  }

  if (is503) {
    return {
      title: 'Máy chủ model đang quá tải tạm thời (HTTP 503 — Hàng đợi đầy)',
      summary:
        'Cổng kết nối model đang bận nên Leader chưa thể tạo danh sách công việc. Bạn có thể thử chạy lại ngay sau vài giây hoặc đổi sang model khác trong Cấu hình.',
      meta: metaBits.join(' · '),
      isTransient: true,
      isUserStopped: false,
      preTaskStop,
    };
  }

  if (is429) {
    return {
      title: 'Model chạm giới hạn tần suất tạm thời (HTTP 429)',
      summary:
        rawErr ||
        'Máy chủ đang giới hạn tốc độ gọi model. Hãy chờ vài giây rồi thử lại hoặc chuyển Leader sang model khác.',
      meta: metaBits.join(' · '),
      isTransient: true,
      isUserStopped: false,
      preTaskStop,
    };
  }

  return {
    title: endLabel,
    summary:
      rawErr ||
      (preTaskStop
        ? 'Phiên điều phối kết thúc trước khi danh sách công việc được khởi tạo.'
        : 'Kiểm tra dòng sự kiện bên phải hoặc nhật ký hệ thống để xem chi tiết.'),
    meta: metaBits.join(' · '),
    isTransient: combined.includes('network') || combined.includes('timeout') || combined.includes('stream_broken'),
    isUserStopped: false,
    preTaskStop,
  };
}

// Render markdown thông qua hàm FP.md sẵn có của hệ thống (đã escape XSS an toàn)
export function renderSafeMd(mdText: string): string {
  if (!mdText) return '';
  if (window.FP && typeof window.FP.md === 'function') {
    return window.FP.md(mdText);
  }
  return mdText
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\n/g, '<br>');
}
