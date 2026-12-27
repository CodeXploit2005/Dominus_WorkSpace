// Script tạm: chạy lệnh JS trong renderer qua CDP để kiểm tra UI.
const WebSocket = require('ws');
const http = require('http');

function getTargets() {
  return new Promise((resolve, reject) => {
    http.get('http://127.0.0.1:9222/json', (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => resolve(JSON.parse(d)));
    }).on('error', reject);
  });
}

async function main() {
  const expr = process.argv[2] || '1+1';
  const targets = await getTargets();
  const page = targets.find((t) => t.type === 'page');
  if (!page) throw new Error('không có page CDP');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => ws.on('open', r));
  ws.send(JSON.stringify({
    id: 1,
    method: 'Runtime.evaluate',
    params: { expression: expr, returnByValue: true, awaitPromise: true },
  }));
  const result = await new Promise((resolve) => {
    ws.on('message', (m) => {
      const msg = JSON.parse(m.toString());
      if (msg.id === 1) resolve(msg);
    });
  });
  ws.close();
  const r = result.result || {};
  if (r.exceptionDetails) {
    console.log('LỖI:', r.exceptionDetails.exception && r.exceptionDetails.exception.description);
    process.exitCode = 1;
  } else {
    console.log(JSON.stringify(r.result && r.result.value));
  }
}

main().catch((e) => { console.error(e.message); process.exit(1); });
