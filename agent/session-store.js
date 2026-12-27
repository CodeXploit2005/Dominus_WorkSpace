// agent/session-store.js — ghi hội thoại của tab API ra file JSONL ĐÚNG ĐỊNH DẠNG pi.
//
// Vì sao: "Phiên gần đây" (session-log.js / recentSessions) và resume của app đọc file
// JSONL dưới ~/.free-pi/agent/sessions/<slug>/…. Tab API phải ghi CÙNG định dạng đó thì
// phần cũ của app không phải sửa — phiên cũ (của pi) và phiên mới (của app) hiện chung
// một danh sách, và tab API mở lại được phiên của chính nó qua `--session <id>` ảo.
//
// Cấu trúc một dòng (đối chiếu với parseEntry trong session-log.js):
//   {"type":"session","id":"…","cwd":"…","timestamp":…}      ← dòng đầu
//   {"type":"message","timestamp":…,"message":{"role":"user","content":[{"type":"text","text":"…"}]}}
//   {"type":"message","timestamp":…,"message":{"role":"assistant","content":[{type:"text"|"toolCall"|"thinking"}]}}
//   {"type":"message","timestamp":…,"message":{"role":"toolResult","toolName":"read","content":[{"type":"text","text":"…"}]}}
//   {"type":"model_change","provider":"free-pi","modelId":"particle","timestamp":…}
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const log = require('../session-log');   // slugFor, sessionsRoot, sessionIdOf

function fileFor(folder, id) {
  if (!id || !folder) return null;
  try {
    const dir = path.join(log.sessionsRoot(), log.slugFor(folder));
    fs.mkdirSync(dir, { recursive: true });
    const ts = Date.now().toString(36).toUpperCase();
    return path.join(dir, `${ts}_${id}.jsonl`);
  } catch { return null; }
}

// Tìm file hiện có của session id (sau khi mở lại app — ghi tiếp, không tạo file mới).
function existingFile(folder, id) {
  if (!id || !folder) return null;
  const file = log.fileForSession(folder, id);
  return file || null;
}

function open(folder, id, cwd, mode = 'workspace') {
  const existing = existingFile(folder, id);
  if (existing) return existing;
  const file = fileFor(folder, id);
  if (!file) return null;
  try {
    fs.appendFileSync(file, JSON.stringify({
      type: 'session', id, mode, cwd: String(cwd || folder), timestamp: Date.now()
    }) + '\n', 'utf8');
    return file;
  } catch { return null; }
}

function push(file, lines) {
  if (!file || !Array.isArray(lines) || !lines.length) return;
  try {
    const text = lines.map(l => typeof l === 'string' ? l : JSON.stringify(l)).join('\n') + '\n';
    fs.appendFileSync(file, text, 'utf8');
  } catch {}
}

// Các hàm chuyển message view (pi shape) sang dòng JSONL. Trả [] nếu không có gì ghi.
function linesForMessage(m) {
  if (!m) return [];
  const ts = Date.now();
  if (m.role === 'user') {
    if (!m.text) return [];
    return [{ type: 'message', timestamp: ts, message: { role: 'user', content: [{ type: 'text', text: m.text }] } }];
  }
  if (m.role === 'assistant') {
    const content = [];
    let had = false;
    for (const p of Array.isArray(m.parts) ? m.parts : []) {
      if (p.kind === 'text' && p.text) { content.push({ type: 'text', text: p.text }); had = true; }
      else if (p.kind === 'tool' && p.name) {
        // `id` bắt buộc phải ghi: toolResult sau đó trỏ về bằng tool_call_id. Thiếu id
        // thì khi resume phiên cũ, lịch sử tool bị đứt (assistant.tool_calls ↔ tool
        // result không khớp) ⇒ model không thấy kết quả đã chạy ⇒ quên việc đang làm.
        content.push({ type: 'toolCall', name: p.name, arguments: p.args || {}, id: p.id || '' });
        had = true;
      }
    }
    if (!had) return [];
    return [{ type: 'message', timestamp: ts, message: { role: 'assistant', content } }];
  }
  if (m.role === 'toolResult') {
    // tool_call_id = id của assistant.tool_calls mà kết quả này trả lời (xem ở trên).
    return [{
      type: 'message', timestamp: ts,
      message: { role: 'toolResult', toolName: m.name || 'tool', tool_call_id: m.id || '', content: [{ type: 'text', text: String(m.text || '') }] }
    }];
  }
  return [];
}

function modelChangeLine(provider, modelId) {
  return { type: 'model_change', provider, modelId, timestamp: Date.now() };
}

module.exports = { fileFor, existingFile, open, push, linesForMessage, modelChangeLine };
