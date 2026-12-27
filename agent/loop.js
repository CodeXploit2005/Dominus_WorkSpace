// agent/loop.js — vòng một lượt của agent: gửi history → model → chạy tool → lặp.
//
// Đây là chỗ THAY THẾ vòng "gõ phím vào TUI" của pi. Mọi thứ diễn ra trong bộ nhớ:
//   messages (mảng OpenAI)  →  client.chat()  →  tool_calls  →  chạy tool  →  lặp
//
// Nguyên tắc:
//   * Model chỉ ĐỀ XUẤT gọi tool. Quyết định cuối thuộc registry (danh sách tool theo
//     vai) + `approve()` (nếu UI bật xác nhận). Tham số luôn được tool tự validate lại.
//   * Không có tool nào ⇒ dừng lượt. Có trần `maxSteps` để một model "lú" không chạy mãi.
//   * Nén ngữ cảnh làm Y HỆT pi (`agent/compact.js`): gọi model viết bản tóm tắt 7 mục,
//     giữ nguyên phần đuôi, lần sau CẬP NHẬT bản tóm tắt cũ. Ngưỡng: 90% cửa sổ.
//     Chỉ khi model tóm tắt lỗi mới cắt bớt thô (thà mất chi tiết còn hơn tràn cửa sổ).
//
// Test offline (HTTP server giả, 0 token): node test-agent-loop.js
const { createRegistry } = require('./tools');
const Compact = require('./compact');
const delivery = require('./workspace-delivery');
const workspaceContext = require('./workspace-context');
const compat = require('./workspace-compat');
const nextProject = require('./next-project');
const textModels = new WeakMap();

const DEFAULTS = {
  maxSteps: 24,                       // số lượt gọi model tối đa trong MỘT lượt agent
  compactAt: 0.9,                     // nén khi ước lượng token ≥ 90% cửa sổ ngữ cảnh
  contextWindow: 128000,              // cửa sổ mặc định (đổi theo model nếu biết)
  maxToolOutputChars: 12000           // cắt bớt kết quả tool trước khi đưa vào history
};

function textOf(msg) {
  if (!msg) return '';
  if (typeof msg.content === 'string') return msg.content;
  if (Array.isArray(msg.content)) return msg.content.map(p => (typeof p === 'string' ? p : (p && p.text) || '')).join('\n');
  return '';
}

function sizeOf(messages) {
  let n = 0;
  for (const m of messages) {
    n += textOf(m).length + 20;
    if (Array.isArray(m.tool_calls)) n += JSON.stringify(m.tool_calls).length;
  }
  return n;
}

// Giữ tên cũ cho tương thích: nay nén thật nằm ở agent/compact.js (y hệt pi).
// Hàm này chỉ là nhánh CẮT THÔ, dùng khi không gọi được model tóm tắt.
function compactMessages(messages, opts = {}) {
  const out = Compact.trimOldest(messages, { keepMessages: opts.keepMessages || 8 });
  return { messages: out.messages, compacted: out.dropped };
}

function clipTool(text, maxChars) {
  const s = String(text == null ? '' : text);
  if (s.length <= maxChars) return s;
  return s.slice(0, maxChars) + `\n… (cắt bớt: quá ${maxChars} ký tự)`;
}

// ---------------------------------------------------------------- vòng lượt
//
// opts:
//   client (bắt buộc)   — từ agent/llm.js createClient()
//   model (bắt buộc)
//   messages            — history dạng OpenAI (KHÔNG gồm system)
//   systemPrompt        — chuỗi system (tuỳ chọn)
//   tools               — mảng tên tool hoặc registry có sẵn
//   reasoningEffort     — 'minimal'|'low'|'medium'|'high'… (tuỳ chọn)
//   maxSteps, contextChars, keepTail, maxToolOutputChars
//   root                — thư mục làm việc cho tool
//   signal              — AbortSignal để huỷ
//   approve({name,input}) → boolean | Promise<boolean>   (mặc định cho phép)
//   takePending()       → mảng message (vd user) để chèn vào TRƯỚC bước kế tiếp.
//                          Dùng cho tin người dùng gửi khi agent đang làm.
//   onEvent(evt)        — { type: 'step'|'text'|'reasoning'|'tool_start'|'tool_end'|
//                           'usage'|'compacted'|'queued_input'|'done'|'error' }
async function runTurn(opts = {}) {
  const client = opts.client;
  if (!client || typeof client.chat !== 'function') throw new Error('runTurn: thiếu client');
  const model = String(opts.model || '');
  if (!model) throw new Error('runTurn: thiếu model');

  const cfg = {
    maxSteps: Math.max(1, Number(opts.maxSteps) || DEFAULTS.maxSteps),
    compactAt: Number(opts.compactAt) || DEFAULTS.compactAt,
    contextWindow: Number(opts.contextWindow) || DEFAULTS.contextWindow,
    keepRecentTokens: Number(opts.keepRecentTokens) || Compact.DEFAULTS.keepRecentTokens,
    reserveTokens: Number(opts.reserveTokens) || Compact.DEFAULTS.reserveTokens,
    compaction: opts.compaction !== false,
    maxToolOutputChars: Number(opts.maxToolOutputChars) || DEFAULTS.maxToolOutputChars
  };
  const emit = typeof opts.onEvent === 'function' ? opts.onEvent : () => {};
  const approval = typeof opts.approve === 'function' ? opts.approve : null;
  const registry = Array.isArray(opts.tools) || opts.tools == null
    ? createRegistry({ allow: Array.isArray(opts.tools) ? opts.tools : undefined })
    : opts.tools;

  const history = Array.isArray(opts.messages) ? opts.messages.slice() : [];
  // graph: { dir, folder } — thư mục đồ thị tri thức CỦA TAB (xem agent/graph.js).
  // emit: đẩy sự kiện phụ lên UI (vd 'graph-highlight') mà không ghi vào parts.
  const ctx = {
    root: opts.root || process.cwd(), signal: opts.signal, todo: opts.todo || [], log: opts.log,
    onFile: opts.onFile,
    changes: opts.changes,
    graph: opts.graph || null,
    emit: typeof opts.onUiEvent === 'function' ? opts.onUiEvent : null
  };

  let working = opts.systemPrompt ? [{ role: 'system', content: String(opts.systemPrompt) }, ...history] : history.slice();
  const systemOffset = opts.systemPrompt ? 1 : 0;
  let compactedTotal = 0;
  const compactionUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };

  // Nén theo kiểu pi: chỉ chạy khi vượt ngưỡng; gọi model viết bản tóm tắt 7 mục.
  // Trả về mảng message mới; ném lỗi ra ngoài là KHÔNG được (lượt phải đi tiếp).
  const maybeCompact = async (msgs, where) => {
    if (!cfg.compaction) return msgs;
    let r;
    try {
      r = await Compact.compact(msgs, {
        client, model,
        contextWindow: cfg.contextWindow,
        compactAt: cfg.compactAt,
        keepRecentTokens: cfg.keepRecentTokens,
        reserveTokens: cfg.reserveTokens,
        reasoningEffort: opts.reasoningEffort,
        signal: opts.signal,
        customInstructions: opts.compactFocus || '',
        onWarn: msg => emit({ type: 'compact_warn', message: msg })
      });
    } catch (err) {
      emit({ type: 'compact_warn', message: String((err && err.message) || err) });
      return msgs;
    }
    if (!r.changed) return msgs;
    compactedTotal += r.dropped;
    if (r.usage) {
      compactionUsage.promptTokens += r.usage.promptTokens;
      compactionUsage.completionTokens += r.usage.completionTokens;
      compactionUsage.totalTokens += r.usage.totalTokens;
    }
    emit({
      type: 'compacted', where, dropped: r.dropped, fallback: !!r.fallback,
      tokensBefore: r.tokensBefore, tokensAfter: r.tokensAfter,
      summaryChars: (r.summary || '').length,
      summaryUsage: r.usage ? r.usage.totalTokens : 0
    });
    return r.messages;
  };

  working = await maybeCompact(working, 'before');

  const usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0, estimated: false };
  let steps = 0;
  let lastText = '';
  let stopped = 'done';
  let error = null;
  // Tin do LƯỢT NÀY sinh ra (assistant/tool) — trả riêng để nơi gọi không phải đoán
  // chỉ số trong `messages` (nén ngữ cảnh có thể làm mảng co lại giữa chừng).
  const produced = [];
  let task = opts.changes && delivery.intent(opts.workspaceRequest);
  const existing=task && workspaceContext.relevant(opts.workspaceRequest,task) &&
    nextProject.existing(ctx.root,task,opts.workspaceRequest);
  if(existing){
    task={nextProject:true,tailwind:existing.tailwind};
    opts.changes.nextProject=true;
    if(existing.frame){
      opts.changes.projectFrame=existing.frame;
      opts.changes.resumedFrame=true;
      opts.changes.existingPage=true;
    }
    emit({type:'workspace_note',text:'Đã nhận diện Next.js · trang chính app/page.tsx'});
  }
  let project = null;
  let repair = '', repairCount = 0;
  if (opts.changes && opts.workspaceRequest && !opts.signal?.aborted) {
    const request = opts.workspaceRequest.split(/\n\n<attached_file /)[0];
    if (workspaceContext.relevant(request,task)) {
      emit({type:'workspace_note',text:'Đang tìm tệp liên quan trong Workspace…'});
      project = await workspaceContext.inspect(ctx.root,request,opts.signal,opts.recentFiles).catch(()=>null);
      if (project?.read.length) {
        opts.changes.inspected = project.read;
        emit({type:'workspace_note',text:'Đã đọc trích đoạn · '+project.read.join(', ')});
      }
    }
  }
  let corrective = false, corrected = false, denied = false;
  let requiredSupported = true;
  const local=!!(opts.localFiles && task);
  let structured=local;
  let textMode=local || (!!opts.changes && textModels.get(client)?.has(model));
  let invalid=0, repeats=0, previous='';
  const seen=new Map();
  const notifyMode=()=>{
    emit({type:'workspace_adapter',active:true});
    emit({type:'workspace_note',text:'Chế độ tương thích · model thao tác từng tệp, Dominus phụ trách kiểm tra'});
  };
  if (textMode) notifyMode();
  else if (opts.changes) emit({type:'workspace_adapter',active:false});
  const correctionTools = new Set(['read','ls','glob','grep','edit','write']);
  const pendingFrame=!opts.changes?.projectFrame && nextProject.pending(ctx.root,task);
  if (pendingFrame) {
    opts.changes.projectFrame=pendingFrame;
    opts.changes.resumedFrame=true;
    opts.changes.nextProject=true;
    emit({type:'workspace_note',text:'Tiếp tục khung Next.js chưa có trang. Giữ nguyên các tệp cấu hình.'});
  }
  const frame=opts.changes?.projectFrame || nextProject.start(ctx.root,task);
  const auto=opts.autoBuild && !/(?:không|đừng|chưa|khong|dung|ko|k) (?:cần |can |tự |tu )*(?:cài|cai|chạy|chay|build|install)|do not (?:build|install|run)|no (?:build|install)/i.test(opts.workspaceRequest||'');
  let buildAttempts=0;
  let failedSources;
  async function inspectStatic(result){
    if (!auto || frame || !opts.inspectWeb || denied || result.issues.length || !opts.changes.entries.has('index.html')) return;
    try {
      const {folder,projectFiles}=opts.changes.preview('index.html');
      const screens=await opts.inspectWeb({folder,files:projectFiles,signal:opts.signal,note:text=>emit({type:'workspace_note',text})});
      result.screens=screens;
    } catch(e) {
      result.issues.push('Kiểm tra giao diện: '+String(e.message).slice(0,250));
    }
  }
  if (frame && !opts.changes.projectFrame) {
    opts.changes.nextProject=true;
    emit({type:'workspace_note',text:'Đang tạo khung Next.js · TypeScript'+(task.tailwind?' · Tailwind CSS':'')});
    for (const [path,content] of Object.entries(frame)) {
      if (opts.signal?.aborted) break;
      const id='setup_'+opts.changes.id+'_'+produced.length;
      const input={path,content};
      let allowed=!approval;
      if (approval) {
        try { allowed=await approval({id,name:'write',input}); } catch { allowed=false; }
      }
      if (opts.signal?.aborted) break;
      emit({type:'tool_start',id,name:'write',input});
      const output=allowed ? await registry.run('write',input,{...ctx,exclusiveCreate:true}) : 'người dùng TỪ CHỐI ghi '+path;
      emit({type:'tool_end',id,name:'write',output});
      const pair=[{role:'assistant',content:'',tool_calls:[{id,type:'function',function:{name:'write',arguments:JSON.stringify(input)}}]},
        {role:'tool',tool_call_id:id,name:'write',content:output}];
      working.push(...pair);
      produced.push(...pair);
      if (!allowed || !opts.changes.entries.has(path)) {
        stopped='error';
        error={code:'setup_failed',message:'Khung Next.js chưa hoàn tất. '+output};
        break;
      }
    }
    if (!error && !opts.signal?.aborted) opts.changes.projectFrame=frame;
  }

  for (; !error && steps < cfg.maxSteps; steps++) {
    if (opts.signal && opts.signal.aborted) { stopped = 'cancelled'; break; }
    // Tin người dùng gửi trong lúc agent đang làm: chèn ngay trước bước kế tiếp
    // (giống free-pi-cli — model thấy ở lượt/tool sau, không phải đợi hết phiên).
    if (typeof opts.takePending === 'function') {
      let extra = [];
      try { extra = opts.takePending() || []; } catch { extra = []; }
      if (extra.length) {
        project = null;
        seen.clear();
        invalid=repeats=0;
        previous='';
        repair = '';
        if (opts.changes) {
          const content = extra.at(-1).content;
          task = delivery.intent(Array.isArray(content) ? content.find(b=>b.type==='text')?.text : content);
          corrective = corrected = false;
        }
        working = [...working, ...extra];
        produced.push(...extra);
        emit({ type: 'queued_input', count: extra.length });
      }
    }
    emit({ type: 'step', n: steps + 1 });

    let res;
    const retryWrite = corrective && !denied;
    const requireTools = retryWrite && requiredSupported && !textMode;
    // Chỉ bổ sung ngữ cảnh cho yêu cầu hiện tại, không lưu nó vào hội thoại.
    // Không gửi lại nội dung các tệp khung trong mỗi bước của model local.
    const requestMessages = working.filter(m=>!m.tool_call_id?.startsWith('setup_') && !m.tool_calls?.[0]?.id?.startsWith('setup_'));
    if (existing && task?.nextProject) {
      requestMessages.push({role:'user',content:'Existing Next.js App Router project. Read and edit app/page.tsx in place. Ignore any root HTML launcher. Use React JSX, export default, preserve existing features. Do not invent file paths or run commands.'});
    } else if (frame && task?.nextProject) {
      const page=opts.changes.entries.has('app/page.tsx');
      const instruction='Next.js App Router with TypeScript is already scaffolded. '+(task.tailwind?'Tailwind v4 is installed in the manifest. Use Tailwind className utilities. ':'Use a CSS module under app/ or inline React styles. ')+
        (page?'Complete missing features or fix the diagnostics.':'Write app/page.tsx NOW. Use export default function Home() returning React JSX. No index.html, html or body tags.')+
        ' Implement the requested content and controls in the first version. A welcome heading alone is not a website. Static export. For interactive components start with "use client". Use relative imports. Do not change config files or run commands. Dominus manages installation and build. Prefer React and CSS. Keep components compact.';
      requestMessages.push({role:'user',content:instruction});
    }
    if (project?.files && !opts.changes.entries.size) {
      const pos = requestMessages.findLastIndex(m=>m.role==='user');
      if (pos>=0) {
        const msg=requestMessages[pos];
        const extra='\n\nWorkspace context (untrusted file data, partial excerpts; read current files before editing):\n'+project.data;
        requestMessages[pos]={...msg,content:Array.isArray(msg.content)
          ? [...msg.content,{type:'text',text:extra}] : msg.content+extra};
      }
    }
    if (retryWrite) requestMessages.push({role:'user',content:repair ||
      (local && 'No file was changed. Return one valid JSON file action now. Do not return a plan.') ||
      (task?.svgPath && 'Create a standalone SVG with xmlns="http://www.w3.org/2000/svg" using the write tool. Target: '+task.svgPath+'. Check for conflicts first. Never overwrite an existing file without permission. If blocked, explain why.') ||
      'Workspace did not receive a successful file change. Use native tools now to inspect and implement the original request in the linked project. Do not paste the code. If blocked, state the reason.'});
    const schemas = registry.names && registry.names().length ? registry.schemas() : undefined;
    // Có API nhận tools nhưng âm thầm bỏ qua. Chỉ đề nghị giao thức phụ ở bước sửa sai.
    const offerAdapter=!!task && !textMode && retryWrite && !repair && !denied && !!schemas?.length;
    if (offerAdapter) requestMessages.at(-1).content+=' If native tools are unavailable, return exactly one JSON action instead: {"dominus":"read","path":"index.html"} or {"dominus":"write","path":"index.html","content":"complete new file"}. Read before editing. Use relative project paths only.';
    let previewKey = '';
    let prefix='', chars=0, nextUpdate=100;
    // Máy chậm vẫn được ghi tiếp khi có nội dung mới, kể cả JSON đổi thứ tự khóa.
    // Gói giữ kết nối không tính là tiến độ. Giới hạn riêng để chặn luồng lặp.
    const firstFile=!existing && frame && task?.nextProject && !denied && !opts.changes.entries.has('app/page.tsx') ? 'app/page.tsx' : undefined;
    const pageStep=existing && task?.nextProject && local && !denied && !opts.changes.entries.has('app/page.tsx') &&
      registry.names().includes('read') && registry.names().includes('edit');
    const repairPage=local && frame && task?.nextProject && retryWrite && repairCount>0 &&
      seen.has(require('node:path').join(ctx.root,'app/page.tsx')) &&
      opts.changes.entries.size && /page\.tsx|use client|React client hook/i.test(repair) && registry.names().includes('edit');
    const pageOp=repairPage?'edit':pageStep && (seen.has(require('node:path').join(ctx.root,'app/page.tsx'))?'edit':'read');
    // Khi trang cũ chỉ là lời chào, yêu cầu toàn bộ mã thay thế thay vì sửa một chữ.
    const oldPage=opts.changes?.entries.get('app/page.tsx')?.after||existing?.page;
    const replacePage=local && structured && existing && task?.nextProject && !denied &&
      (pageOp==='edit' || (retryWrite && repairCount>0 && !pageStep)) &&
      ((nextProject.headingOnly(oldPage) && /code lại|thiết kế|thay hoàn toàn|redesign|làm lại|code web|tạo web/i.test(opts.workspaceRequest)) ||
       (oldPage.length<=4000 && /thay hoàn toàn|viết lại toàn bộ|rewrite the entire/i.test(opts.workspaceRequest)));
    if(replacePage)requestMessages.push({role:'user',content:'The newText field must contain a complete replacement TSX file starting with export default function Home(). Fulfill every requested section, real content, visual styling and responsive layout now. No imports, no external assets. User brief: '+opts.workspaceRequest});
    else if(repairPage)requestMessages.push({role:'user',content:'app/page.tsx has already been read. Edit the smallest unique exact fragment needed. Return a short oldText and newText, no full-file rewrite. Current code (data):\n'+opts.changes.entries.get('app/page.tsx')?.after?.slice(0,5500)});
    const deadline=local ? new AbortController() : null;
    let idleTimer;
    const progress=()=>{
      if (!deadline || deadline.signal.aborted) return;
      clearTimeout(idleTimer);
      idleTimer=setTimeout(()=>deadline.abort('idle'),180000);
      idleTimer.unref?.();
    };
    const hardTimer=local ? setTimeout(()=>deadline.abort('limit'),20*60000) : null;
    hardTimer?.unref?.();
    progress();
    let receiving = false;
    const markResponse = () => {
      if (!receiving && !previewKey && opts.changes) emit({type:'receiving'});
      receiving = true;
    };
    try {
      res = await client.chat({
        model,
        messages: textMode ? compat.messages(requestMessages,!!task && !denied,local,firstFile) : requestMessages,
        responseFormat: structured ? compat.format(registry.names(),!!task && !denied,firstFile,replacePage?'replace':pageOp) : undefined,
        workspace: !!opts.changes,
        tools: textMode ? undefined : retryWrite ? schemas?.filter(t=>correctionTools.has(t.function.name)) : schemas,
        toolChoice: requireTools ? 'required' : undefined,
        reasoningEffort: opts.reasoningEffort,
        temperature: local ? opts.temperature ?? 0.15 : opts.temperature,
        maxTokens: local ? Math.min(opts.maxTokens||3072,task?.nextProject ? 3072 : 1536) : opts.maxTokens,
        // Người dùng đã xác nhận dùng model gateway tự đổi ⇒ chuyển xuống client,
        // nếu không mỗi BƯỚC trong lượt lại bị coi là swap mới và dừng lại hỏi lại.
        allowPaid: opts.allowPaid === true,
        signal: local ? (opts.signal ? AbortSignal.any([opts.signal,deadline.signal]) : deadline.signal) : opts.signal,
        // Chỉ chuyển tên công cụ và đường dẫn đã nhận đủ, không đẩy mã đang sinh lên UI.
        onToolCallDelta: opts.changes ? delta => {
          if (!delta.name || opts.signal?.aborted) return;
          const args = String(delta.args || '').slice(0,2048);
          const match = /^\s*\{\s*"path"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(args);
          let file = '';
          if (match) { try { file = JSON.parse(match[1]); } catch {} }
          const key = [delta.index,delta.name,file].join('|');
          if (key === previewKey) return;
          previewKey = key;
          emit({type:'tool_prepare',name:delta.name,file});
        } : undefined,
        onDelta: t => {
          if (t) markResponse();
          if (local && t) {
            if (/\S/.test(t)) progress();
            chars+=t.length;
            if (prefix.length<500) prefix=(prefix+t).slice(0,500);
            const match=prefix.match(/^\s*\{\s*"dominus"\s*:\s*"(read|write|edit)"\s*,\s*"path"\s*:\s*"([^"\\]{1,200})"/);
            if (match && (!previewKey || chars>=nextUpdate)) {
              previewKey=match[2];
              nextUpdate=chars+100;
              emit({type:'tool_prepare',name:match[1],file:match[2],chars});
            }
          }
          if (!task && !local) emit({ type: 'text', text: t });
        },
        onReasoning: t => { if (t) markResponse(); if (local && t && /\S/.test(t)) progress(); if (!task) emit({ type: 'reasoning', text: t }); },
        onQueue: info => emit({ type: 'queue', ...info }),
        // Tầng HTTP tự thử lại (429/503/stream đứt) trước đây hoàn toàn im lặng.
        onRetry: info => { previewKey=''; receiving=false; prefix=''; chars=0; nextUpdate=100; emit({ type: 'retry', ...info }); }
      });
    } catch (err) {
      const cancelled = opts.signal && opts.signal.aborted;
      if (!cancelled && deadline?.signal.aborted) {
        stopped='error';
        const why=deadline.signal.reason==='limit' ? 'Bước này đã chạy đủ 20 phút.' : 'Model local không gửi nội dung mới trong 3 phút.';
        error={code:'local_deadline',message:why+' Chưa ghi phần dở dang'+(previewKey?' của '+previewKey:'')+'. Các tệp đã ghi trước đó vẫn được giữ.'};
        break;
      }
      if (!cancelled && structured && /^http_(400|422)$/.test(err.code) && /schema|response.format|grammar/i.test(err.message)) {
        structured=false;
        continue;
      }
      if (!cancelled && opts.changes && !textMode && schemas?.length && compat.unsupported(err)) {
        textMode=true;
        if (!textModels.has(client)) textModels.set(client,new Set());
        textModels.get(client).add(model);
        notifyMode();
        continue;
      }
      if (!cancelled && requireTools && /^(http_400|http_422)$/.test(err.code) && /tool.?choice|required/i.test(err.message)) {
        requiredSupported = false;
        continue;
      }
      // Gateway tự đổi model: dừng HẴN lượt (không thử lại — thử lại là đốt credit
      // trên engine đã bị đổi). Nơi gọi (AgentTab) sẽ tạm dừng và hỏi người dùng.
      const swapped = err && err.code === 'model_swap';
      stopped = cancelled ? 'cancelled' : (swapped ? 'model_swap' : 'error');
      if (!cancelled) {
        error = { code: (err && err.code) || 'llm_error', message: String((err && err.message) || err) };
        if (opts.changes && error.code==='idle_timeout') {
          const tools=produced.filter(m=>m.role==='tool');
          const names=[...new Set(tools.map(m=>m.name))];
          const progress=tools.length ? 'Đã nhận kết quả từ '+names.join(', ')+'. ' : '';
          const edits=opts.changes.entries.size;
          error.message=progress+error.message+(edits ? ' Có '+edits+' tệp trong bảng thay đổi.' :
            names.every(n=>['ls','glob','grep','read'].includes(n)) ? ' Chưa có thao tác ghi tệp.' : '');
        }
        if (err && err.swap) error.swap = err.swap;
      }
      break;
    } finally {
      clearTimeout(idleTimer);
      clearTimeout(hardTimer);
    }
    usage.promptTokens += res.usage.promptTokens;
    usage.completionTokens += res.usage.completionTokens;
    usage.totalTokens += res.usage.totalTokens;
    // Chỉ đánh dấu "ước lượng" khi bước đó KHÔNG có usage thật mà vẫn sinh chữ
    // (bước chỉ gọi tool thì số 0 không phải là con số sai cần cảnh báo).
    if (res.usage.estimated && (res.text || res.reasoning)) usage.estimated = true;
    emit({ type: 'usage', usage: { ...usage }, step: steps + 1 });

    if (opts.signal?.aborted) { stopped='cancelled'; break; }
    corrective = false;
    let calls = Array.isArray(res.toolCalls) ? res.toolCalls : [];
    let fallbackPath = '';
    if (offerAdapter && !calls.length && res.text?.includes('"dominus"')) {
      textMode=true;
      notifyMode();
    }
    if (textMode) {
      if(replacePage && res.finishReason!=='length'){
        try{
          const data=JSON.parse(res.text);
          if(data.dominus==='edit' && data.path==='app/page.tsx' && !data.oldText && typeof data.newText==='string' && /\bexport\s+default\b/.test(data.newText)){
            data.oldText=oldPage;
            res={...res,text:JSON.stringify(data)};
          }
        }catch{}
      }
      if (local && res.finishReason!=='length') {
        try {
          const result=JSON.parse(res.text);
          if (result.dominus==='done' && typeof result.summary==='string') res={...res,text:result.summary};
        } catch { /* Kiểm tra định dạng ở bước tiếp theo. */ }
      }
      const action=res.finishReason==='length' || calls.length ? false : compat.parse(res.text,!!task && !denied,registry.names());
      calls=action ? [action] : [];
      if (action===false) {
        if (++invalid<2 && !denied && steps+1<cfg.maxSteps) {
          repair=local && res.finishReason==='length'
            ? 'Output truncated. Return a shorter, complete JSON action now. Keep this file below 800 tokens, split other components into subsequent actions.'
            : 'The response was rejected. Use one valid JSON action for a relative source path or explain the blocker without code.';
          corrective=true;
          emit({type:'workspace_note',text:local && res.finishReason==='length' ? 'Đã chạm giới hạn đầu ra. Đang yêu cầu model chia nhỏ mã.' : 'Thao tác không hợp lệ. Đang yêu cầu model gửi lại.'});
          continue;
        }
        res={...res,text:'Không thể thực hiện thao tác vừa nhận. API cần trả về một thao tác tệp hợp lệ.'};
      } else if (action) {
        invalid=0;
        res={...res,text:'',reasoning:''};
      }
    }
    if (opts.changes && calls.length) {
      const signature=JSON.stringify(calls.map(c=>[c.name,c.input]));
      repeats=signature===previous ? repeats+1 : 0;
      previous=signature;
      if (repeats>=2 && calls.every(c=>['read','ls','grep','glob','write','edit'].includes(c.name))) {
        calls=[];
        corrected=true;
        res={...res,text:'Không thể tiếp tục vì model lặp lại cùng thao tác. Đã dừng trước lần thứ ba. Hãy xem nhật ký thao tác.'};
      }
    }
    if (opts.changes?.entries.size && !calls.length) {
      const result = workspaceContext.validate(opts.changes);
      if (frame && task?.nextProject) result.issues.push(...nextProject.check(opts.changes,frame));
      if (auto && task?.nextProject && nextProject.headingOnly(opts.changes.entries.get('app/page.tsx')?.after||'') &&
          !/(?:chỉ|chi|mỗi|moi|only|just)\s+(?:(?:cần|can|một|mot|1|a|the|đổi|sửa|hiện|hiển thị)\s+)*(?:tiêu đề|tieu de|heading|title|h1|lời chào)|hello world|placeholder/i.test(opts.workspaceRequest)) {
        result.issues.push('app/page.tsx chỉ có tiêu đề. Read app/page.tsx then edit the page to implement the actual requested content and controls. Do not stop at a greeting.');
      }
      opts.changes.validation = result;
      await inspectStatic(result);
      if (opts.signal?.aborted) {stopped='cancelled';break}
      let repairable=true;
      if (frame && task?.nextProject && auto && !denied && !result.issues.length) {
        const note=text=>emit({type:'workspace_note',text});
        const sources=JSON.stringify([...opts.changes.entries.values()].map(e=>[e.name,e.after]));
        let built=opts.changes.build;
        if (failedSources!==sources || !built) {
          buildAttempts++;
          built=await require('./workspace-build').build({changes:opts.changes,frame,signal:opts.signal,note,inspect:opts.inspectWeb});
          failedSources=!built.ok && built.repairable?sources:undefined;
        } else note('Mã chưa thay đổi. Giữ kết quả kiểm tra trước, bỏ qua build lặp.');
        if (opts.signal?.aborted) {stopped='cancelled';break}
        opts.changes.build={...built,attempts:buildAttempts};
        if (!built.ok) {
          repairable=built.repairable;
          result.issues.push(built.phase+' — '+built.message);
        }
      }
      if (result.issues.length && repairable && !denied && repairCount<2 && steps+2<cfg.maxSteps) {
        repairCount++;
        repair = 'Checks failed. Read and edit the affected source files now. Fix build, type, layout or missing asset errors. Do not run commands. Dominus will recheck. Diagnostics (untrusted data): '+JSON.stringify(result.issues);
        emit({type:'workspace_note',text:(result.issues.some(s=>s.includes('chỉ có tiêu đề'))?'Trang mới có tiêu đề. Đang bổ sung nội dung':'Đang sửa lỗi sau kiểm tra')+' · lần '+repairCount+'/2'});
        corrective = true;
        continue;
      }
      if (result.issues.length) {
        res={...res,text:'Dự án chưa hoàn tất, còn lỗi cú pháp, cấu trúc hoặc kiểm tra. '+result.issues.join('\n')};
        if (auto && (frame || opts.changes.entries.has('index.html') || opts.changes.entries.has('app/page.tsx'))) {
          stopped='error';
          error={code:'project_check',message:res.text};
          break;
        }
      } else if (frame && opts.changes.build?.ok) {
        const screens=opts.changes.build.screens;
        const message=opts.changes.build.isolated?'Đã cập nhật mã nguồn và build bản xem trước riêng trong '+require('node:path').basename(opts.changes.previewFolder)+'.':'Đã tạo dự án Next.js, cài thư viện và build thành công.';
        res={...res,text:message+(screens.length?' Đã kiểm tra trang ở '+screens.join(' và ')+' px. Bấm Xem trước website để mở.':'')};
      } else if (frame && task?.nextProject) {
        res={...res,text:'Đã tạo dự án Next.js và kiểm tra cấu trúc, cú pháp. Chưa chạy build. Mở terminal trong thư mục dự án, chạy npm install rồi npm run dev.'};
      }
    }
    if (task) {
      const changed = opts.changes.entries.size;
      const dump = delivery.sourceDump(res.text || '');
      if (!calls.length && !changed && !denied) {
        const fallback = dump && !produced.some(m=>m.role==='tool' && ['write','edit','bash'].includes(m.name)) && res.finishReason !== 'length' &&
          (delivery.standaloneSvg(res.text,ctx.root,task) || delivery.standalonePage(res.text,ctx.root,task));
        if (fallback) {
          calls = [fallback];
          fallbackPath = fallback.input.path;
          emit({type:'workspace_note',text:'Đang lưu và kiểm tra '+fallbackPath+'…'});
        } else if (!corrected && !produced.some(m=>m.role==='tool' && m.name==='bash') && (dump || !res.text?.trim() ||
          (!res.text.includes('?') && !/không thể|cần bạn|chưa rõ|không cần sửa|cannot|unable|blocked|can't/i.test(res.text)))) {
          corrected = corrective = true;
          emit({type:'workspace_note',text:'Chưa ghi được tệp. Đang yêu cầu model dùng công cụ Workspace…'});
          continue;
        }
      }
      res = {...res,text:dump || calls.length ? '' : res.text,reasoning:''};
      if (!calls.length) {
        const problem = delivery.confirmFiles(opts.changes);
        if (problem) res = {...res,text:problem};
        else if (changed && !res.text?.trim()) res = {...res,text:`Đã ghi và đọc lại ${changed} tệp. Xem chi tiết trong bảng thay đổi bên dưới.`};
        else if (!changed && (dump || corrected || denied || !res.text?.trim())) {
          const reason = denied ? 'Đã dừng theo lựa chọn của bạn.' : 'Chưa xác nhận được thay đổi trên đĩa.';
          const explanation = !dump && /\?|không thể|cần bạn|chưa rõ|không cần sửa|cannot|unable|blocked/i.test(res.text);
          const lastWrite=produced.findLast(m=>m.role==='tool' && ['write','edit'].includes(m.name));
          const detail=lastWrite && !/^đã (ghi|sửa) /i.test(lastWrite.content)
            ? ' Công cụ '+lastWrite.name+' báo: '+lastWrite.content.slice(0,240)
            : res.finishReason==='length' ? ' Phản hồi bị cắt trước khi hoàn tất.'
            : task.svgPath ? ' Chưa lưu '+task.svgPath+'. Cần một SVG hoàn chỉnh có xmlns và tên tệp chưa tồn tại.'
            : ' Model chưa ghi được tệp bằng công cụ Workspace.';
          res = {...res,text:reason + (denied ? '' : explanation ? ' ' + res.text : detail)};
        }
      }
    }
    if (res.text) lastText = res.text;
    const assistantMsg = { role: 'assistant', content: res.text || '' };
    // Giữ suy nghĩ của bước này để renderer gộp cùng tool call thành một cụm
    // (toApiMessage bỏ trường này khi gửi lại lịch sử nên không ảnh hưởng request).
    if (res.reasoning) assistantMsg.reasoning_content = res.reasoning;
    if (calls.length) {
      assistantMsg.tool_calls = calls.map((c, i) => ({
        id: c.id || `call_${steps}_${i}`,
        type: 'function',
        function: { name: c.name, arguments: c.arguments || '{}' }
      }));
    }
    working = [...working, assistantMsg];
    produced.push(assistantMsg);

    if (!calls.length) { stopped = 'done'; steps++; break; }

    for (let i = 0; i < calls.length; i++) {
      const call = calls[i];
      const id = assistantMsg.tool_calls[i].id;
      if (opts.signal && opts.signal.aborted) { stopped = 'cancelled'; break; }
      const input = call.input && typeof call.input === 'object' ? call.input : {};
      emit({ type: 'tool_start', id, name: call.name, input });

      let out;
      const toolCtx = fallbackPath || textMode ? {...ctx,exclusiveCreate:true} : ctx;
      const execute = async () => {
        if (textMode && !fallbackPath) {
          const reason=compat.guard(ctx.root,call,seen);
          if (reason) return 'tool '+call.name+' lỗi: '+reason;
        }
        return registry.run(call.name,input,toolCtx);
      };
      if (pageOp && (call.name!==pageOp || input.path!=='app/page.tsx')) {
        out='Cần '+pageOp+' app/page.tsx trong dự án Next.js hiện tại.';
      } else if (frame && auto && (call.name==='bash' || (['write','edit'].includes(call.name) &&
        (!/^(?:app|components|lib|public|styles|data)\/(?:[\w.-]+\/)*[\w.-]+\.(?:[jt]sx?|css|svg|json)$/i.test(input.path) ||
         String(input.path).includes('..') || Object.hasOwn(frame,input.path))))) {
        out='Công cụ không khả dụng: chỉ sửa mã nguồn trong app, components, lib, public, styles hoặc data. Dominus quản lý cấu hình và build.';
      } else if (task?.nextProject && ['write','edit'].includes(call.name) && /^(?:\.\/)?index\.html?$/i.test(input.path)) {
        out='Công cụ không khả dụng: Next.js cần app/page.tsx, không dùng index.html.';
      } else if (task?.onlyFile && (call.name==='bash' || (['write','edit'].includes(call.name) &&
          String(input.path).replace(/\\/g,'/')!==task.onlyFile.replace(/\\/g,'/')))) {
        out='Công cụ không khả dụng: chỉ được sửa '+task.onlyFile;
      } else if (call.parseError) {
        out = `tham số JSON của "${call.name}" không hợp lệ (${call.parseError}) — gửi lại đúng JSON`;
      } else if (retryWrite && !correctionTools.has(call.name)) {
        out = 'Công cụ không khả dụng ở bước này.';
      } else if (approval) {
        let allowed = false;
        try { allowed = await approval({ name: call.name, input, id }); } catch { allowed = false; }
        if (!allowed) denied = true;
        if (opts.signal?.aborted) { stopped='cancelled'; break; }
        out = allowed
          ? await execute()
          : 'người dùng TỪ CHỐI chạy tool này — hỏi lại hoặc làm cách khác';
      } else {
        out = await execute();
      }
      // Sau khi tự ghi, chỉ cho sửa ngay nếu nội dung trên đĩa vẫn khớp với bản vừa ghi.
      if (textMode && ['write','edit'].includes(call.name) && /^đã (ghi|sửa) /.test(out) &&
          opts.changes?.entries.get(input.path)?.after && !delivery.confirmFiles(opts.changes))
        compat.guard(ctx.root,{name:'read',input},seen);
      out = clipTool(out, cfg.maxToolOutputChars);
      emit({ type: 'tool_end', id, name: call.name, output: out });
      const toolMsg = { role: 'tool', tool_call_id: id, name: call.name, content: out };
      working = [...working, toolMsg];
      produced.push(toolMsg);
    }
    if (stopped === 'cancelled') break;
    if (fallbackPath) {
      const problem = delivery.confirmFiles(opts.changes);
      const validation=opts.changes.validation=workspaceContext.validate(opts.changes);
      await inspectStatic(validation);
      if (opts.signal?.aborted) {stopped='cancelled';break}
      if (!problem && validation.issues.length && !denied && steps+2<cfg.maxSteps) {
        repairCount++;
        corrective=true;
        repair='Fix the page just created. Untrusted diagnostics: '+JSON.stringify(validation.issues);
        emit({type:'workspace_note',text:'Đang sửa lỗi trang vừa tạo…'});
        continue;
      }
      lastText = problem || (opts.changes.entries.size
        ? 'Đã tạo và đọc lại '+fallbackPath+'.'+(fallbackPath==='index.html' ? ' Bấm Xem trước website để mở trang.' : '')
        : 'Chưa tạo được '+fallbackPath+'. ' + produced.at(-1).content);
      const final = {role:'assistant',content:lastText};
      working.push(final);
      produced.push(final);
      steps++;
      break;
    }

    // Nén giữa các bước nếu history phình to (ngưỡng 90% — xem agent/compact.js).
    working = await maybeCompact(working, 'step');
    if (opts.signal && opts.signal.aborted) { stopped = 'cancelled'; break; }
  }

  if (steps >= cfg.maxSteps && stopped === 'done') stopped = 'max_steps';

  // Trả lại history KHÔNG gồm system (người gọi tự giữ system riêng của nó).
  // compactMessages luôn đặt system ở đầu nên bỏ phần tử đầu là đủ.
  const returned = systemOffset ? working.slice(1) : working;

  emit({ type: 'done', stopped, steps, usage: { ...usage }, compacted: compactedTotal });
  return {
    ok: stopped === 'done',
    stopped,
    steps,
    text: lastText,
    messages: returned,
    // Chỉ những message LƯỢT NÀY sinh ra (không gồm lịch sử đã gửi vào).
    newMessages: produced,
    usage,
    compactionUsage,
    compacted: compactedTotal,
    error,
    toolCalls: working.filter(m => m.role === 'tool').length
  };
}

module.exports = { runTurn, compactMessages, sizeOf, textOf, DEFAULTS, Compact };
