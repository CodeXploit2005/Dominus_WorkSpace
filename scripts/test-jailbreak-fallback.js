#!/usr/bin/env node
'use strict';

// Kiểm fallback: ghi ra thư mục tạm rồi so byte với file .txt nguồn.
// Chạy: node scripts/test-jailbreak-fallback.js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const ROOT = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-jailbreak-'));
const userData = path.join(tmp, 'userdata');
fs.mkdirSync(userData, { recursive: true });

// jailbreak.js kéo theo cli.js; cả hai cần electron.app. Chặn ở Module._load
// thay vì cài electron giả, để test chạy được bằng node trần.
const stub = {
  app: {
    getPath(name) {
      if (name === 'userData') return userData;
      if (name === 'exe') return path.join(tmp, 'install', 'Pi.exe');
      return tmp;
    }
  }
};
const load = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'electron') return stub;
  return load.call(this, request, ...rest);
};

function fail(msg) {
  console.error(`FAIL ${msg}`);
  process.exitCode = 1;
}

const jail = require(path.join(ROOT, 'jailbreak.js'));
const source = fs.readFileSync(path.join(ROOT, 'jailbreak', `${jail.DEFAULT_NAME}.txt`));

const out = path.join(tmp, 'out');
fs.mkdirSync(out);
const written = jail.writeDefault(out);

if (!written) {
  fail('writeDefault trả null');
} else {
  const got = fs.readFileSync(written);
  console.log(`ghi: ${path.basename(written)} ${got.length} bytes (nguồn ${source.length})`);
  if (path.basename(written) !== `${jail.DEFAULT_NAME}.txt`) fail(`tên file sai: ${path.basename(written)}`);
  if (!got.equals(source)) fail('byte không khớp nguồn');
  else console.log('byte khớp nguồn');
  if (fs.existsSync(`${written}.tmp`)) fail('còn sót file .tmp');
}

// Gọi lần hai: file đã có thì ghi đè, không nhân đôi hay đổi tên.
const second = jail.writeDefault(out);
if (!second || !fs.readFileSync(second).equals(source)) fail('lần ghi thứ hai hỏng');

const entries = fs.readdirSync(out).sort();
console.log(`thư mục sau 2 lần ghi: ${entries.join(', ')}`);
if (entries.length !== 1) fail(`số file sai: ${entries.length}`);

fs.rmSync(tmp, { recursive: true, force: true });
console.log(process.exitCode ? 'jailbreak-fallback: HỎNG' : 'jailbreak-fallback: OK');
