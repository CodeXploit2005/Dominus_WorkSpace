#!/usr/bin/env node
// scripts/vendor-python.js — tải Python + graphify vào vendor/ để bộ cài "cài là chạy".
//
// Vì sao: graphify cần Python 3.12 + vài chục gói (numpy, networkx, tree-sitter…).
// Máy người dùng thường KHÔNG có, mà Python 3.15 thì cài graphify không được.
// Nên ta nhúng sẵn một Python standalone đã lược bớt vào bộ cài (electron-builder
// extraResources) — máy đích không cần cài gì.
//
// Kết quả (đo thật 12/2026):
//   vendor/python  ~56 MB   (python-build-standalone 3.12, đã prune)
//   vendor/pydeps  ~118 MB  (graphifyy + deps, đã bỏ grammar không dùng)
//   nén lại trong bộ cài  ~47 MB  ⇒ installer 113 MB → ~160 MB
//
// Chạy:  node scripts/vendor-python.js          (chỉ khi cần tạo/cập nhật vendor/)
//        node scripts/vendor-python.js --check  (kiểm tra vendor đã có chưa)
//
// KHÔNG chạy trong predist: build phải chạy được offline, và vendor 174 MB không commit.
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const VENDOR = path.join(ROOT, 'vendor');
const PY_DIR = path.join(VENDOR, 'python');
const DEPS_DIR = path.join(VENDOR, 'pydeps');
const EXE = path.join(PY_DIR, 'python.exe');

// Python standalone: bản install_only_stripped (không test suite, không static lib).
// Tên file có patch version + ngày phát hành nên KHÔNG hard-code: hỏi API GitHub lấy asset
// 3.12 mới nhất; dự phòng bằng URL đã biết tốt (khi API bị rate-limit).
const PY_FALLBACK = 'https://github.com/astral-sh/python-build-standalone/releases/download/20251014'
  + '/cpython-3.12.12+20251014-x86_64-pc-windows-msvc-install_only_stripped.tar.gz';
const PY_ASSET_RE = /^cpython-3\.12\.\d+\+\d+-x86_64-pc-windows-msvc-install_only_stripped\.tar\.gz$/;

// Grammar tree-sitter bỏ đi để tiết kiệm ~30 MB: project dùng app JS/Electron + Python.
// Muốn hỗ trợ thêm ngôn ngữ thì bỏ nó khỏi danh sách này rồi chạy lại script.
const DROP_GRAMMARS = ['verilog', 'fortran', 'julia', 'objc', 'scala', 'swift', 'elixir', 'zig', 'lua', 'kotlin'];
// Phần của Python không cần cho CLI: test suite, IDE, GUI toolkit, header/libs.
const DROP_PY = ['include', 'libs', 'Lib/test', 'Lib/idlelib', 'Lib/tkinter', 'Lib/ensurepip', 'tcl'];

const log = (...a) => console.log('[vendor-python]', ...a);

function hasVendor() {
  if (!fs.existsSync(EXE)) return false;
  const g = path.join(DEPS_DIR, 'graphify');
  return fs.existsSync(g);
}

function rm(p) { try { fs.rmSync(p, { recursive: true, force: true }); } catch {} }

function prunePycache(dir) {
  let n = 0;
  const walk = d => {
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        if (e.name === '__pycache__') { rm(p); n++; } else walk(p);
      }
    }
  };
  walk(dir);
  return n;
}

function download(url, dest) {
  return new Promise((resolve, reject) => {
    const go = (u, redirects = 0) => {
      if (redirects > 5) return reject(new Error('quá nhiều redirect'));
      https.get(u, { headers: { 'user-agent': 'fp-gui-vendor' } }, res => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          return go(res.headers.location, redirects + 1);
        }
        if (res.statusCode !== 200) { res.resume(); return reject(new Error(`HTTP ${res.statusCode} cho ${u}`)); }
        const total = Number(res.headers['content-length'] || 0);
        let got = 0, last = 0;
        const out = fs.createWriteStream(dest);
        res.on('data', c => {
          got += c.length;
          if (total && Date.now() - last > 2000) {
            last = Date.now();
            log(`  … ${(got / 1048576).toFixed(1)}/${(total / 1048576).toFixed(1)} MB`);
          }
        });
        res.pipe(out);
        out.on('finish', () => out.close(() => resolve(dest)));
        out.on('error', reject);
      }).on('error', reject);
    };
    go(url);
  });
}

// Hỏi GitHub API để lấy URL thật của bản 3.12 mới nhất. Lỗi mạng/API ⇒ PY_FALLBACK.
function resolvePythonUrl() {
  return new Promise(resolve => {
    const done = url => resolve(url || PY_FALLBACK);
    const req = https.get('https://api.github.com/repos/astral-sh/python-build-standalone/releases/latest', {
      headers: { 'user-agent': 'fp-gui-vendor', accept: 'application/vnd.github+json' }
    }, res => {
      if (res.statusCode !== 200) { res.resume(); return done(null); }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', c => { body += c; if (body.length > 4e6) { res.destroy(); done(null); } });
      res.on('end', () => {
        try {
          const j = JSON.parse(body);
          const hit = (j.assets || []).find(a => PY_ASSET_RE.test(a.name));
          done(hit ? hit.browser_download_url : null);
        } catch { done(null); }
      });
    });
    req.on('error', () => done(null));
    req.setTimeout(15000, () => { req.destroy(); done(null); });
  });
}

async function main() {
  if (process.argv.includes('--check')) {
    const ok = hasVendor();
    log(ok ? `vendor OK: ${EXE}` : 'CHƯA có vendor/ — tính năng đồ thị sẽ cần Python của máy');
    process.exit(ok ? 0 : 1);
  }

  fs.mkdirSync(VENDOR, { recursive: true });
  const tgz = path.join(VENDOR, 'python.tar.gz');

  if (!fs.existsSync(EXE)) {
    const url = await resolvePythonUrl();
    log(`tải ${url}`);
    await download(url, tgz);
    log('giải nén…');
    // tar có sẵn trong Windows 10+ (bsdtar) nên không cần thư viện ngoài.
    const r = spawnSync('tar', ['-xzf', tgz, '-C', VENDOR], { stdio: 'inherit' });
    if (r.status !== 0) throw new Error('tar thất bại (Windows cần `tar` trong PATH)');
    // Gói giải nén ra thư mục `python/`.
    rm(tgz);
    log(`python: ${(fs.statSync(EXE).size / 1048576).toFixed(0)} MB (chưa prune)`);
  } else {
    log('đã có vendor/python, bỏ qua tải');
  }

  log('prune python…');
  for (const rel of DROP_PY) rm(path.join(PY_DIR, rel));
  log(`  xoá ${prunePycache(PY_DIR)} thư mục __pycache__`);

  if (!hasVendor() || process.argv.includes('--force')) {
    log('cài graphifyy vào vendor/pydeps…');
    const pip = spawnSync(EXE, ['-m', 'pip', 'install', '--no-cache-dir', '--no-warn-script-location',
      '--target', DEPS_DIR, 'graphifyy>=0.9,<1'], { stdio: 'inherit' });
    if (pip.status !== 0) throw new Error('pip install thất bại');

    log('bỏ grammar không dùng…');
    let dropped = 0;
    for (const name of fs.readdirSync(DEPS_DIR)) {
      if (!name.startsWith('tree_sitter_')) continue;
      if (DROP_GRAMMARS.some(g => new RegExp(`^tree_sitter_${g}(_|$)`).test(name))) {
        rm(path.join(DEPS_DIR, name));
        dropped++;
      }
    }
    log(`  bỏ ${dropped} gói grammar`);
    prunePycache(DEPS_DIR);
  }

  // Xác nhận chạy được bằng chính runtime đã nhúng.
  const ver = spawnSync(EXE, ['-c', 'import graphify,sys;print(graphify.__version__ if hasattr(graphify,"__version__") else "ok")'], {
    encoding: 'utf8',
    env: { ...process.env, PYTHONHOME: PY_DIR, PYTHONPATH: DEPS_DIR }
  });
  if (ver.status !== 0) {
    console.error(ver.stderr || ver.stdout);
    throw new Error('runtime nhúng không import được graphify');
  }
  log(`OK — graphify chạy được từ vendor/ (${String(ver.stdout).trim()})`);

  const size = d => {
    let n = 0;
    const walk = p => {
      let st; try { st = fs.statSync(p); } catch { return; }
      if (st.isDirectory()) { let e = []; try { e = fs.readdirSync(p); } catch {} e.forEach(x => walk(path.join(p, x))); }
      else n += st.size;
    };
    walk(d);
    return (n / 1048576).toFixed(0);
  };
  log(`python ${size(PY_DIR)} MB · pydeps ${size(DEPS_DIR)} MB`);
  const vOut = spawnSync(EXE, ['-c', 'import sys;print(sys.version.split()[0])'], {
    encoding: 'utf8', env: { ...process.env, PYTHONHOME: PY_DIR }
  });
  fs.writeFileSync(path.join(PY_DIR, 'VERSION.txt'),
    `python ${String(vOut.stdout || '').trim()} (standalone, pruned) + graphifyy (vendored)\n`
    + `tạo: ${new Date().toISOString()}\nnguồn: python-build-standalone (PSF license)\n`);
}

main().catch(err => { console.error('[vendor-python] LỖI:', err.message); process.exit(1); });
