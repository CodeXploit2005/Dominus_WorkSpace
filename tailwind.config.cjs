/** @type {import('tailwindcss').Config} */
const colors = require('tailwindcss/colors');
// Chỉ đổi màu chữ trạng thái, giữ các màu nền trong suốt của huy hiệu.
const statusText = Object.fromEntries(['emerald','rose','teal','violet','indigo','amber','sky'].map(name => [
  name, Object.fromEntries([100,200,300,400].map(n => [n, `light-dark(${colors[name][800]}, ${colors[name][n]})`]))
]));
module.exports = {
  important: '.fp-tw-scope',
  corePlugins: {
    // Tắt preflight toàn cục để không reset CSS của khung Chat / Terminal / Hộp thoại cũ
    preflight: false,
  },
  content: ['./src-ma/**/*.{ts,tsx}'],
  theme: {
    extend: {
      textColor: statusText,
      colors: {
        white: 'rgba(var(--ink-rgb), <alpha-value>)',
        zinc: { 100: 'light-dark(#202c47, #f4f4f5)', 200: 'light-dark(#273750, #e4e4e7)',
          300: 'light-dark(#34445e, #d4d4d8)', 400: 'light-dark(#516078, #a1a1aa)',
          500: 'light-dark(#606e84, #71717a)', 600: 'light-dark(#657288, #52525b)',
          950: 'light-dark(#fff, #09090b)' },
        ma: {
          bg: 'var(--bg)',
          s0: 'var(--surface-0)',
          s1: 'var(--surface-1)',
          s2: 'var(--surface-2)',
          s3: 'var(--surface-3)',
          s4: 'var(--surface-4)',
          border: 'var(--border)',
          'border-soft': 'var(--border-soft)',
          'border-strong': 'var(--border-strong)',
          text: 'var(--text)',
          strong: 'var(--text-strong)',
          body: 'var(--text-body)',
          muted: 'var(--muted)',
          dim: 'var(--dim)',
          accent: 'var(--accent)',
          'accent-2': 'var(--accent-2)',
          'accent-bg': 'var(--accent-bg)',
          'accent-text': 'var(--accent-text)',
          ok: 'var(--ok)',
          warn: 'var(--warn)',
          err: 'var(--err)',
          info: 'var(--info)',
        },
      },
      fontFamily: {
        sans: ['Inter', 'Segoe UI Variable', 'Segoe UI', 'system-ui', 'sans-serif'],
        mono: ['JetBrains Mono', 'Cascadia Code', 'Consolas', 'monospace'],
      },
    },
  },
  plugins: [],
};
