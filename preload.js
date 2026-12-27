// Cầu nối giữa renderer và tiến trình chính. Renderer không có Node, chỉ thấy
// đúng danh sách hàm dưới đây.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const invoke = (channel, payload) => ipcRenderer.invoke(channel, payload);
const on = (channel, cb) => ipcRenderer.on(channel, (_e, payload) => cb(payload));

contextBridge.exposeInMainWorld('freePi', {
  init: () => invoke('app:init'),
  workspaceChanges: (id,batch,action,index) => invoke('workspace:changes',{id,batch,action,index}),

  // --- tab
  createTab: (opts) => invoke('tab:create', opts || {}),
  closeTab: (id) => invoke('tab:close', { id }),
  focusTab: (id) => invoke('tab:focus', { id }),
  renameTab: (id, title) => invoke('tab:rename', { id, title }),
  restartTab: (id, fresh) => invoke('tab:restart', { id, fresh }),
  reorderTabs: (ids) => invoke('tab:reorder', { ids }),
  snapshotTab: (id) => invoke('tab:snapshot', { id }),

  // --- chat / terminal
  submit: (text, id, attachments) => invoke('chat:submit', { id, text, attachments: Array.isArray(attachments) ? attachments : [] }),
  pickChatFiles: (opts) => invoke('chat:pick-files', opts || {}),
  readDroppedPaths: (paths, id) => invoke('chat:read-paths', { id, paths: Array.isArray(paths) ? paths : [] }),
  workspaceFiles: (id) => invoke('chat:workspace-files', { id }),
  savePastedImage: (dataUrl, name, id) => invoke('chat:save-pasted-image', { id, dataUrl, name }),
  // Y1 — dừng LƯỢT đang chạy, giữ tab để chat tiếp.
  stopTurn: (id) => invoke('chat:stop', { id }),
  messages: (id) => invoke('chat:messages', { id }),
  // Gateway tự đổi model ⇒ tab bị tạm dừng; bấm "Tiếp tục" để gỡ (model-guard.js).
  resumeSwap: (id) => invoke('chat:resume-swap', { id }),
  write: (data, id) => invoke('term:write', { id, data }),
  snapshot: (id) => invoke('term:snapshot', { id }),

  // --- folder & lịch sử phiên trò chuyện
  chooseFolder: () => invoke('folder:choose'),
  setFolder: (id, folder) => invoke('folder:set', { id, folder }),
  recentFolders: () => invoke('folder:recent'),
  recentSessions: (folder, opts) => invoke('sessions:recent', { folder, ...(opts || {}) }),
  deleteSession: (sessionId, folder) => invoke('sessions:delete', { sessionId, folder }),

  // --- provider / models.json
  providers: () => invoke('providers:list'),
  providerKey: (id) => invoke('providers:key', { id }),
  probeProvider: (baseUrl, key, quick) => invoke('providers:probe', { baseUrl, key, quick: quick === true }),
  saveProvider: (payload) => invoke('providers:save', payload),
  removeProvider: (id) => invoke('providers:remove', { id }),
  providerUsage: () => invoke('providers:usage'),
  // Số liệu tài khoản free-pi: credits hôm nay, token, request (GET /me/stats).
  freepiStats: (opts) => invoke('freepi:stats', opts || {}),
  // Proxy hàng đợi Bansos: trạng thái + bật/tắt.
  cancelQueue: () => invoke('proxy:cancel'),
  // Catalog model: xem trạng thái làm ấm và bắt tải lại khi /model thiếu Particle-1.
  catalogState: () => invoke('catalog:get'),
  warmCatalog: (restart, id) => invoke('catalog:warm', { restart: restart === true, id }),

  // FreePi inference API — nguồn danh sách model (không cần mở menu /model của pi).
  // Khoá chỉ nằm trong userData và renderer chỉ nhận bản che (masked).
  freepiKeyGet: () => invoke('freepi:keyGet'),
  freepiKeyTest: (key) => invoke('freepi:keyTest', { key: key || '' }),
  freepiKeySet: (key) => invoke('freepi:keySet', { key: key || '' }),
  freepiKeyClear: () => invoke('freepi:keyClear'),
  freepiModels: (force) => invoke('freepi:models', { force: force === true }),
  onProxyState: (cb) => on('proxy:state', cb),

  // --- model của tab
  modelList: (id, force) => invoke('model:list', { id, force: !!force }),
  setModel: (ref, id) => invoke('model:set', { id, ref }),

  // --- mức suy nghĩ (Thinking / Effort tuỳ model)
  thinkingCaps: (provider, id) => invoke('thinking:caps', { provider, id }),
  thinkingCapsTab: (id) => invoke('thinking:capsTab', { id }),
  thinkingLevels: (id) => invoke('thinking:levels', { id }),
  setThinking: (id, level, persist) => invoke('thinking:set', { id, level, persist: !!persist }),
  cycleThinking: (id) => invoke('thinking:cycle', { id }),
  declareThinking: (provider, id, patch) => invoke('thinking:declare', { provider, id, patch }),

  // --- quyền hạn / jailbreak
  license: () => invoke('license:get'),
  setLicenseKey: (key) => invoke('license:set', { key }),
  jailbreakList: () => invoke('jailbreak:list'),
  jailbreakState: (id) => invoke('jailbreak:state', { id }),
  jailbreakRun: (id, name, opts = {}) => invoke('jailbreak:run', { id, name, ...(opts || {}) }),
  jailbreakOpenFolder: () => invoke('jailbreak:openFolder'),

  // --- phong cách jailbreak (ghép prompt bằng cách thay đoạn)
  styleSchema: () => invoke('style:schema'),
  styleList: () => invoke('style:list'),
  styleGet: (id, imported = false) => invoke('style:get', { id, imported }),
  styleImport: (paths) => invoke('style:import', { paths }),
  styleDrop: files => invoke('style:import', { paths: files.map(file => webUtils.getPathForFile(file)).filter(Boolean) }),
  stylePickImport: () => invoke('style:pickImport'),
  stylePreview: (values, base) => invoke('style:preview', { values, base }),
  styleSave: (payload) => invoke('style:save', payload),
  styleDelete: (payload) => invoke('style:delete', payload),
  styleHeal: () => invoke('style:heal'),

  // --- app
  getSettings: () => invoke('settings:get'),
  setSettings: (patch) => invoke('settings:set', patch),

  // --- Ultimate Retry (tự gửi lại khi lỗi tạm thời)
  getUltimateRetry: () => invoke('retry:get'),
  setUltimateRetry: (on, max) => invoke('retry:apply', { on, max }),

  // --- theme & hình nền khung chat
  applyThemeWindow: (name) => invoke('theme:apply', { name }),
  chooseBackground: () => invoke('bg:choose'),
  openExternal: (url) => invoke('open:external', { url }),
  showInFolder: (target) => invoke('shell:showItemInFolder', { target }),
  quit: () => ipcRenderer.send('app:quit'),

  // --- multi-agent (tab riêng kind:'multiagent')
  maList: () => invoke('ma:list'),
  maCreate: (opts) => invoke('ma:create', opts || {}),
  maClose: (id) => invoke('ma:close', { id }),
  maFocus: (id) => invoke('ma:focus', { id }),
  maRename: (id, title) => invoke('ma:rename', { id, title }),
  maGet: (id) => invoke('ma:get', { id }),
  maConfigure: (id, config) => invoke('ma:configure', { id, config }),
  maCatalog: () => invoke('ma:catalog'),
  maResult: (id, action, file) => invoke('ma:result', { id, action, file }),
  maResponseStyle: (id, styleId) => invoke('ma:response-style', { id, styleId }),
  maAutoResponseStyle: (id, enabled) => invoke('ma:auto-response-style', { id, enabled }),
  maStart: (id, goal, confirm, newProject) => invoke('ma:start', { id, goal, newProject, confirm: confirm === true }),
  maAbort: (id) => invoke('ma:abort', { id }),
  maTermSnapshot: (id, agentId) => invoke('ma:term-snapshot', { id, agentId }),
  maLayout: (id, layout) => invoke('ma:layout', { id, layout }),
  maEvents: (id, since) => invoke('ma:events', { id, since }),
  // T2: phiên của tab MA (để resume `--session` từ panel "Phiên gần đây").
  maSessions: (id, limit) => invoke('ma:sessions', { id, limit }),
  maResumeSession: (id, agentId, sessionId) => invoke('ma:resume-session', { id, agentId, sessionId }),
  onMaEvent: (cb) => on('ma:event', cb),
  onMaDone: (cb) => on('ma:done', cb),

  // --- đồ thị tri thức (mỗi tab một thư mục riêng)
  graphStatus: (id) => invoke('graph:status', { id }),
  graphData: (id) => invoke('graph:data', { id }),
  graphBuild: (id, force) => invoke('graph:build', { id, force: force === true }),
  onGraphData: (cb) => on('graph:data', cb),
  onGraphLog: (cb) => on('graph:log', cb),
  onGraphHighlight: (cb) => on('graph:highlight', cb),

  // --- sự kiện
  onTabs: (cb) => on('tabs:update', cb),
  onChat: (cb) => on('chat:update', cb),
  onScreen: (cb) => on('screen:update', cb),
  onScreenLight: (cb) => on('screen:light', cb),
  onTabReady: (cb) => on('tab:ready', cb),
  onTabExit: (cb) => on('tab:exit', cb),
  onSubmitResult: (cb) => on('chat:submit-result', cb),
  onSwap: (cb) => on('chat:swap', cb),
  onSwapCleared: (cb) => on('chat:swap-cleared', cb),

  // Xác nhận trước khi chạy tool (tab API): main hỏi, renderer trả lời.
  onApprove: (cb) => on('tool:approve', cb),
  answerApprove: (id, allow) => invoke('tool:approve-answer', { id, allow })
});
