import React, { useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  Check,
  Search,
  Crown,
  Wrench,
  FlaskConical,
  Sparkles,
  Cpu,
  Gauge,
} from 'lucide-react';
import { cn } from '../utils';

interface ParsedOption {
  index: number;
  value: string;
  label: string;
  mainLabel: string;
  badge?: string;
  group?: string;
  disabled: boolean;
}

interface OpenSelectState {
  el: HTMLSelectElement;
  rect: DOMRect;
  flavor: 'role' | 'model' | 'think' | 'default';
  options: ParsedOption[];
  currentValue: string;
}

const ROLE_META: Record<
  string,
  { desc: string; color: string; dot: string; Icon: React.FC<{ className?: string }> }
> = {
  leader: {
    desc: 'Điều phối & lập kế hoạch',
    color: 'text-indigo-300',
    dot: 'bg-indigo-400',
    Icon: Crown,
  },
  worker: {
    desc: 'Thực thi công việc',
    color: 'text-emerald-300',
    dot: 'bg-emerald-400',
    Icon: Wrench,
  },
  tester: {
    desc: 'Kiểm thử & nghiệm thu',
    color: 'text-teal-300',
    dot: 'bg-teal-400',
    Icon: FlaskConical,
  },
};

const THINK_LEVEL_BARS: Record<string, { bars: number; hint: string; tone: string }> = {
  off: { bars: 0, hint: 'Tắt suy nghĩ', tone: 'text-zinc-500' },
  minimal: { bars: 1, hint: 'Nhanh nhất', tone: 'text-zinc-400' },
  low: { bars: 2, hint: 'Nhẹ', tone: 'text-sky-300' },
  medium: { bars: 3, hint: 'Cân bằng', tone: 'text-emerald-300' },
  high: { bars: 4, hint: 'Sâu', tone: 'text-indigo-300' },
  xhigh: { bars: 5, hint: 'Rất sâu', tone: 'text-violet-300' },
  max: { bars: 6, hint: 'Tối đa', tone: 'text-amber-300' },
};

function parseLabelParts(raw: string): { mainLabel: string; badge?: string } {
  const parts = raw.split(' · ');
  if (parts.length >= 2) {
    return {
      mainLabel: parts[0].trim(),
      badge: parts.slice(1).join(' · ').trim(),
    };
  }
  return { mainLabel: raw.trim() };
}

function readSelectOptions(el: HTMLSelectElement): ParsedOption[] {
  const list: ParsedOption[] = [];
  let optIdx = 0;

  const pushOpt = (opt: HTMLOptionElement, group?: string) => {
    const raw = (opt.textContent || opt.label || opt.value || '').trim();
    const { mainLabel, badge } = parseLabelParts(raw);
    list.push({
      index: optIdx++,
      value: opt.value,
      label: raw,
      mainLabel,
      badge,
      group,
      disabled: opt.disabled,
    });
  };

  Array.from(el.children).forEach((child) => {
    if (child.tagName === 'OPTGROUP') {
      const grp = (child as HTMLOptGroupElement).label || 'Nhóm';
      Array.from(child.children).forEach((c) => {
        if (c.tagName === 'OPTION') pushOpt(c as HTMLOptionElement, grp);
      });
    } else if (child.tagName === 'OPTION') {
      pushOpt(child as HTMLOptionElement);
    }
  });

  return list;
}

function detectFlavor(
  el: HTMLSelectElement,
  opts: ParsedOption[]
): OpenSelectState['flavor'] {
  if (el.classList.contains('ma-f-role')) return 'role';
  if (el.classList.contains('ma-f-think')) return 'think';
  if (
    el.classList.contains('ma-f-model') ||
    opts.some((o) => !!o.group) ||
    opts.length >= 8
  ) {
    return 'model';
  }
  return 'default';
}

export const CustomSelectPortal: React.FC = () => {
  const [openState, setOpenState] = useState<OpenSelectState | null>(null);
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);

  const popRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const closeMenu = (restoreFocus = false) => {
    setOpenState((prev) => {
      if (prev?.el) {
        delete prev.el.dataset.selectOpen;
        if (restoreFocus && prev.el.isConnected) prev.el.focus();
      }
      return null;
    });
    setQuery('');
  };

  const openForElement = (el: HTMLSelectElement) => {
    const options = readSelectOptions(el);
    if (!options.length) return;
    const flavor = detectFlavor(el, options);
    const rect = el.getBoundingClientRect();
    el.dataset.selectOpen = '1';
    const selectedPos = Math.max(
      0,
      options.findIndex((o) => o.value === el.value)
    );
    setQuery('');
    setActiveIdx(selectedPos);
    setOpenState({
      el,
      rect,
      flavor,
      options,
      currentValue: el.value,
    });
  };

  // Chặn menu <select> mặc định thô của Windows trên toàn ứng dụng và mở Popover hiện đại
  useEffect(() => {
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;

      // Bấm bên trong popover đang mở → để sự kiện cho nút item xử lý
      if (popRef.current && popRef.current.contains(target)) {
        return;
      }

      const sel = target.closest('select') as HTMLSelectElement | null;
      if (sel) {
        if (sel.disabled) return;
        e.preventDefault();
        e.stopPropagation();
        sel.focus();
        setOpenState((cur) => {
          if (cur && cur.el === sel) {
            delete sel.dataset.selectOpen;
            return null;
          }
          if (cur?.el) delete cur.el.dataset.selectOpen;
          setTimeout(() => openForElement(sel), 0);
          return null;
        });
        return;
      }

      // Bấm ra ngoài → đóng menu
      closeMenu(false);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const active = document.activeElement;
      if (
        !openState &&
        active &&
        active.tagName === 'SELECT' &&
        !(active as HTMLSelectElement).disabled
      ) {
        if ([' ', 'Enter', 'ArrowDown', 'ArrowUp'].includes(e.key)) {
          e.preventDefault();
          openForElement(active as HTMLSelectElement);
        }
      }
    };

    const onWindowResizeOrScroll = (e: Event) => {
      if (!openState) return;
      if (popRef.current && e.target instanceof Node && popRef.current.contains(e.target)) {
        return; // Cuộn bên trong danh sách model thì giữ nguyên
      }
      closeMenu(false);
    };

    document.addEventListener('mousedown', onMouseDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onWindowResizeOrScroll);
    document.addEventListener('scroll', onWindowResizeOrScroll, true);
    return () => {
      document.removeEventListener('mousedown', onMouseDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onWindowResizeOrScroll);
      document.removeEventListener('scroll', onWindowResizeOrScroll, true);
    };
  }, [openState]);

  const showSearch =
    openState?.flavor === 'model' && (openState.options.length >= 6 || openState.options.some((o) => !!o.group));

  useEffect(() => {
    if (openState && showSearch) {
      const t = setTimeout(() => searchRef.current?.focus(), 20);
      return () => clearTimeout(t);
    }
  }, [openState, showSearch]);

  const filteredOptions = useMemo(() => {
    if (!openState) return [];
    const q = query.trim().toLowerCase();
    if (!q) return openState.options;
    return openState.options.filter(
      (o) =>
        o.label.toLowerCase().includes(q) ||
        o.value.toLowerCase().includes(q) ||
        (o.group && o.group.toLowerCase().includes(q))
    );
  }, [openState, query]);

  useEffect(() => {
    if (!filteredOptions.length) {
      setActiveIdx(0);
      return;
    }
    const curHit = filteredOptions.findIndex((o) => o.value === openState?.currentValue);
    setActiveIdx(curHit >= 0 ? curHit : 0);
  }, [query]);

  const commitOption = (opt: ParsedOption) => {
    if (!openState || opt.disabled) return;
    const el = openState.el;
    if (el.isConnected) {
      el.selectedIndex = opt.index;
      el.value = opt.value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    closeMenu(true);
  };

  // Điều hướng bàn phím ↑ ↓ Enter Esc khi menu đang mở
  useEffect(() => {
    if (!openState) return;
    const onMenuKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeMenu(true);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIdx((i) => Math.min(filteredOptions.length - 1, i + 1));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIdx((i) => Math.max(0, i - 1));
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const pick = filteredOptions[activeIdx];
        if (pick) commitOption(pick);
      }
    };
    window.addEventListener('keydown', onMenuKey, true);
    return () => window.removeEventListener('keydown', onMenuKey, true);
  }, [openState, filteredOptions, activeIdx]);

  // Cuộn mục đang highlight vào vùng nhìn thấy
  useEffect(() => {
    if (!listRef.current) return;
    const row = listRef.current.querySelector(`[data-opt-pos="${activeIdx}"]`) as HTMLElement | null;
    if (row) row.scrollIntoView({ block: 'nearest' });
  }, [activeIdx]);

  // Tính toạ độ hiển thị thông minh (tự lật lên trên nếu sát mép dưới màn hình)
  const layoutStyle = useMemo(() => {
    if (!openState) return {};
    const { rect, flavor } = openState;
    const minW = flavor === 'model' ? 320 : flavor === 'role' ? 216 : flavor === 'think' ? 196 : 168;
    const width = Math.min(window.innerWidth - 16, Math.max(rect.width, minW));
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));

    const spaceBelow = window.innerHeight - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    const flipUp = spaceBelow < 230 && spaceAbove > spaceBelow;
    const maxListH = Math.max(140, Math.min(310, (flipUp ? spaceAbove : spaceBelow) - (showSearch ? 52 : 12)));

    return {
      width,
      left,
      maxListH,
      flipUp,
      top: flipUp ? undefined : rect.bottom + 6,
      bottom: flipUp ? window.innerHeight - rect.top + 6 : undefined,
    };
  }, [openState, showSearch]);

  // Nhóm các option theo group để vẽ tiêu đề Provider đẹp mắt
  const groupedRender = useMemo(() => {
    const blocks: { group: string | null; items: { opt: ParsedOption; pos: number }[] }[] = [];
    filteredOptions.forEach((opt, pos) => {
      const g = opt.group || null;
      const last = blocks[blocks.length - 1];
      if (!last || last.group !== g) {
        blocks.push({ group: g, items: [{ opt, pos }] });
      } else {
        last.items.push({ opt, pos });
      }
    });
    return blocks;
  }, [filteredOptions]);

  return (
    <AnimatePresence>
      {openState && (
        <motion.div
          ref={popRef}
          initial={{
            opacity: 0,
            y: layoutStyle.flipUp ? 6 : -6,
            scale: 0.97,
          }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{
            opacity: 0,
            y: layoutStyle.flipUp ? 4 : -4,
            scale: 0.98,
          }}
          transition={{ duration: 0.14, ease: [0.16, 1, 0.3, 1] }}
          style={{
            position: 'fixed',
            zIndex: 9999,
            width: layoutStyle.width,
            left: layoutStyle.left,
            top: layoutStyle.top,
            bottom: layoutStyle.bottom,
          }}
          className="rounded-xl bg-ma-s1 backdrop-blur-2xl border border-white/[0.13] shadow-[0_24px_64px_rgba(0,0,0,0.82),0_0_0_1px_rgba(var(--ink-rgb),0.04)] overflow-hidden text-zinc-100 font-sans select-none"
        >
          {/* Thanh tìm kiếm nhanh cho Model Picker */}
          {showSearch && (
            <div className="flex items-center gap-2 px-3 py-2 border-b border-white/[0.08] bg-white/[0.015]">
              <Search className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
              <input
                ref={searchRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Tìm nhanh model hoặc provider…"
                className="w-full bg-transparent border-0 outline-none focus-visible:shadow-none text-[12.5px] text-zinc-100 placeholder:text-zinc-500 font-sans p-0"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  className="text-[11px] text-zinc-400 hover:text-zinc-200 bg-transparent border-0 cursor-pointer px-1"
                >
                  Xoá
                </button>
              )}
            </div>
          )}

          {/* Danh sách lựa chọn */}
          <div
            ref={listRef}
            style={{ maxHeight: layoutStyle.maxListH }}
            className="overflow-y-auto p-1.5 space-y-0.5 fp-select-scroll"
          >
            {!groupedRender.length ? (
              <div className="px-3 py-5 text-center text-[12px] text-zinc-500">
                Không tìm thấy kết quả phù hợp
              </div>
            ) : (
              groupedRender.map((blk, bIdx) => (
                <div key={`${blk.group || 'root'}-${bIdx}`} className={cn(bIdx > 0 && 'pt-1.5')}>
                  {blk.group && (
                    <div className="sticky top-0 z-10 flex items-center justify-between px-2.5 py-1 mb-0.5 rounded-md bg-ma-s1 backdrop-blur-md">
                      <span className="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.11em] text-indigo-300/90">
                        <Cpu className="w-3 h-3 text-indigo-400/80" />
                        {blk.group}
                      </span>
                      <span className="font-mono text-[10px] text-zinc-500">
                        {blk.items.length}
                      </span>
                    </div>
                  )}

                  {blk.items.map(({ opt, pos }) => {
                    const isSelected = opt.value === openState.currentValue;
                    const isHighlighted = pos === activeIdx;

                    // 1) Dòng chọn Vai trò (Leader / Worker / Tester)
                    if (openState.flavor === 'role') {
                      const meta = ROLE_META[opt.value];
                      const IconComp = meta?.Icon || Sparkles;
                      return (
                        <button
                          key={`${opt.index}-${opt.value}`}
                          type="button"
                          data-opt-pos={pos}
                          disabled={opt.disabled}
                          onMouseEnter={() => setActiveIdx(pos)}
                          onClick={() => commitOption(opt)}
                          className={cn(
                            'w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-left border transition-all cursor-pointer',
                            isSelected
                              ? 'bg-indigo-500/15 border-indigo-400/30 text-zinc-100'
                              : isHighlighted
                              ? 'bg-white/[0.07] border-transparent text-zinc-100'
                              : 'bg-transparent border-transparent text-zinc-300'
                          )}
                        >
                          <span className="w-7 h-7 rounded-lg bg-white/[0.05] border border-white/[0.08] flex items-center justify-center shrink-0">
                            <IconComp className={cn('w-3.5 h-3.5', meta?.color || 'text-zinc-300')} />
                          </span>
                          <span className="flex-1 min-w-0">
                            <span className="block text-[12.5px] font-semibold leading-tight">
                              {opt.mainLabel}
                            </span>
                            {meta?.desc && (
                              <span className="block text-[10.5px] text-zinc-400 mt-0.5 truncate">
                                {meta.desc}
                              </span>
                            )}
                          </span>
                          {isSelected && (
                            <Check className="w-3.5 h-3.5 text-indigo-300 shrink-0" />
                          )}
                        </button>
                      );
                    }

                    // 2) Dòng chọn Mức suy nghĩ (Thinking)
                    if (openState.flavor === 'think') {
                      const tmeta = THINK_LEVEL_BARS[opt.value];
                      return (
                        <button
                          key={`${opt.index}-${opt.value}`}
                          type="button"
                          data-opt-pos={pos}
                          disabled={opt.disabled}
                          onMouseEnter={() => setActiveIdx(pos)}
                          onClick={() => commitOption(opt)}
                          className={cn(
                            'w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-left border transition-all cursor-pointer',
                            isSelected
                              ? 'bg-indigo-500/15 border-indigo-400/30 text-zinc-100'
                              : isHighlighted
                              ? 'bg-white/[0.07] border-transparent text-zinc-100'
                              : 'bg-transparent border-transparent text-zinc-300'
                          )}
                        >
                          <span className="flex items-center gap-2 min-w-0">
                            <Gauge className={cn('w-3.5 h-3.5 shrink-0', tmeta?.tone || 'text-zinc-400')} />
                            <span className="font-mono text-[12px] font-medium">
                              {opt.mainLabel}
                            </span>
                          </span>
                          <span className="flex items-center gap-1.5 shrink-0">
                            {tmeta && (
                              <span className="text-[10.5px] text-zinc-500">{tmeta.hint}</span>
                            )}
                            {isSelected && (
                              <Check className="w-3.5 h-3.5 text-indigo-300" />
                            )}
                          </span>
                        </button>
                      );
                    }

                    // 3) Dòng chọn Model hoặc lựa chọn chuẩn
                    const isPlaceholder = opt.value === '';
                    return (
                      <button
                        key={`${opt.index}-${opt.value}`}
                        type="button"
                        data-opt-pos={pos}
                        disabled={opt.disabled}
                        onMouseEnter={() => setActiveIdx(pos)}
                        onClick={() => commitOption(opt)}
                        className={cn(
                          'w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-left border transition-all cursor-pointer',
                          isSelected
                            ? 'bg-indigo-500/15 border-indigo-400/30 text-zinc-100'
                            : isHighlighted
                            ? 'bg-white/[0.07] border-transparent text-zinc-100'
                            : 'bg-transparent border-transparent text-zinc-300',
                          isPlaceholder && 'text-zinc-400 italic'
                        )}
                      >
                        <span
                          className={cn(
                            'truncate text-[12.5px]',
                            openState.flavor === 'model' && !isPlaceholder && 'font-mono text-[12px]',
                            isSelected && 'font-medium text-white'
                          )}
                        >
                          {opt.mainLabel}
                        </span>

                        <span className="flex items-center gap-1.5 shrink-0">
                          {opt.badge && (
                            <span
                              className={cn(
                                'px-1.5 py-0.5 rounded text-[10px] font-mono border',
                                opt.badge.includes('premium')
                                  ? 'bg-amber-500/12 text-amber-300 border-amber-500/25'
                                  : 'bg-emerald-500/10 text-emerald-300 border-emerald-500/20'
                              )}
                            >
                              {opt.badge}
                            </span>
                          )}
                          {isSelected && (
                            <Check className="w-3.5 h-3.5 text-indigo-300 shrink-0" />
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ))
            )}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
