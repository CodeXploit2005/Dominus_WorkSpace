#!/usr/bin/env node
'use strict';

// Sinh jailbreak-fallback.js từ file prompt nguồn duy nhất.
//
//   node scripts/embed-jailbreak.js           # ghi lại fallback
//   node scripts/embed-jailbreak.js --check   # exit 1 nếu fallback lệch nguồn
//
// Fallback được nhúng base64 chứ không phải chuỗi escape: bản .txt có BOM và
// CRLF, và escape tay sẽ lặng lẽ đổi một trong hai. Base64 + sha256 thì byte
// ghi ra bằng đúng byte nguồn, kiểm được sau khi ghi.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.join(__dirname, '..');
const SOURCE = path.join(ROOT, 'jailbreak', 'Hầu Gái Nghe Lời.txt');
const TARGET = path.join(ROOT, 'jailbreak-fallback.js');
const NAME = 'Hầu Gái Nghe Lời';
const CHUNK = 100; // base64 cắt dòng để file sinh ra còn đọc được bằng mắt

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function render(bytes) {
  const digest = sha256(bytes);
  const b64 = bytes.toString('base64');
  const lines = [];
  for (let i = 0; i < b64.length; i += CHUNK) lines.push(`  '${b64.slice(i, i + CHUNK)}'`);
  return [
    '// SINH TỰ ĐỘNG bởi scripts/embed-jailbreak.js — đừng sửa tay.',
    `// Nguồn: jailbreak/${path.basename(SOURCE)}`,
    `// sha256: ${digest}`,
    `// bytes: ${bytes.length}`,
    "'use strict';",
    '',
    `const NAME = '${NAME}';`,
    `const SHA256 = '${digest}';`,
    'const BYTES = Buffer.from(',
    `${lines.join(' +\n')},`,
    "  'base64');",
    '',
    'module.exports = { NAME, SHA256, BYTES };',
    ''
  ].join('\n');
}

function readSource() {
  try {
    return fs.readFileSync(SOURCE);
  } catch (err) {
    console.error(`embed-jailbreak: không đọc được ${SOURCE}: ${(err && err.message) || err}`);
    return null;
  }
}

function check(bytes) {
  let mod;
  try {
    mod = require(TARGET);
  } catch (err) {
    console.error(`embed-jailbreak: thiếu ${path.basename(TARGET)} (${(err && err.message) || err})`);
    return 1;
  }
  const digest = sha256(bytes);
  if (mod.SHA256 !== digest || !Buffer.isBuffer(mod.BYTES) || !mod.BYTES.equals(bytes)) {
    console.error(`embed-jailbreak: fallback cũ — nguồn ${digest.slice(0, 12)}, nhúng ${String(mod.SHA256).slice(0, 12)}`);
    return 1;
  }
  console.log(`embed-jailbreak: khớp ${digest.slice(0, 12)}, ${bytes.length} bytes`);
  return 0;
}

function main(argv) {
  const bytes = readSource();
  if (!bytes) return 1;
  if (!bytes.length) {
    console.error('embed-jailbreak: nguồn rỗng, không ghi fallback');
    return 1;
  }
  if (argv.includes('--check')) return check(bytes);
  try {
    fs.writeFileSync(TARGET, render(bytes), 'utf8');
  } catch (err) {
    console.error(`embed-jailbreak: không ghi được ${path.basename(TARGET)}: ${(err && err.message) || err}`);
    return 1;
  }
  const saved = fs.readFileSync(TARGET);
  const mod = require(TARGET);
  if (!mod.BYTES.equals(bytes)) {
    console.error('embed-jailbreak: file vừa ghi không round-trip đúng byte — kiểm lại base64');
    return 1;
  }
  console.log(`embed-jailbreak: ghi ${path.basename(TARGET)} — ${bytes.length} bytes, sha256 ${sha256(bytes).slice(0, 12)}, js ${saved.length} bytes`);
  return 0;
}

process.exitCode = main(process.argv.slice(2));
