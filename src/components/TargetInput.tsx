import { useEffect, useRef, useState } from "react";
import { Clock, Trash2, X } from "lucide-react";
import {
  clearTargetHistory,
  getTargetHistory,
  removeTargetHistory,
  type HistoryCategory,
} from "../lib/historyStore";

interface TargetInputProps {
  category: HistoryCategory;
  value: string;
  onChange: (val: string) => void;
  onEnter?: () => void;
  disabled?: boolean;
  placeholder?: string;
  /** 外部提交计数变化时自动刷新历史列表 */
  historyVersion?: number;
}

/**
 * 苹果风格带「历史输入记忆」的智能目标输入框
 * - 聚焦或点击右侧时钟图标弹出历史下拉菜单（支持模糊过滤）
 * - 支持一键清空当前输入、删除单条历史、清空全部历史
 * - 支持按 Enter 键直接开始拨测 / 查询
 */
export function TargetInput({
  category,
  value,
  onChange,
  onEnter,
  disabled = false,
  placeholder,
  historyVersion = 0,
}: TargetInputProps) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<string[]>([]);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setItems(getTargetHistory(category));
  }, [category, historyVersion]);

  useEffect(() => {
    const onDocMouseDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocMouseDown);
    return () => document.removeEventListener("mousedown", onDocMouseDown);
  }, []);

  const trimmedVal = value.trim().toLowerCase();
  const isExactHistoryMatch = items.some((item) => item.toLowerCase() === trimmedVal);
  const filtered =
    trimmedVal && !isExactHistoryMatch
      ? items.filter((item) => item.toLowerCase().includes(trimmedVal))
      : items;

  const displayList = filtered.length > 0 ? filtered : items;

  const handleSelect = (item: string) => {
    onChange(item);
    setOpen(false);
  };

  const handleRemove = (e: React.MouseEvent, item: string) => {
    e.stopPropagation();
    setItems(removeTargetHistory(category, item));
  };

  const handleClearAll = (e: React.MouseEvent) => {
    e.stopPropagation();
    clearTargetHistory(category);
    setItems([]);
    setOpen(false);
  };

  return (
    <div ref={containerRef} className="relative w-full">
      <div className="relative flex items-center">
        <input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onFocus={() => {
            if (!disabled) {
              setItems(getTargetHistory(category));
              setOpen(true);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !disabled) {
              setOpen(false);
              onEnter?.();
            } else if (e.key === "Escape") {
              setOpen(false);
            }
          }}
          disabled={disabled}
          placeholder={placeholder}
          autoComplete="off"
          spellCheck={false}
          className="w-full rounded-xl border border-black/[0.1] bg-white py-1.5 pr-14 pl-3 font-mono text-sm text-black/90 focus:border-[#007AFF] focus:ring-2 focus:ring-[#007AFF]/20 focus:outline-none disabled:opacity-60 dark:border-white/[0.12] dark:bg-black/30 dark:text-white/95 dark:focus:border-[#0A84FF]"
        />

        <div className="absolute right-2 flex items-center gap-0.5">
          {value && !disabled && (
            <button
              type="button"
              tabIndex={-1}
              onClick={() => onChange("")}
              className="rounded-md p-1 text-black/35 hover:bg-black/[0.06] hover:text-black/75 dark:text-white/35 dark:hover:bg-white/[0.08] dark:hover:text-white/80"
              title="清空输入"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            tabIndex={-1}
            disabled={disabled}
            onClick={() => {
              setItems(getTargetHistory(category));
              setOpen((v) => !v);
            }}
            className={`rounded-md p-1 transition disabled:opacity-40 ${
              open
                ? "bg-[#007AFF]/12 text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#0A84FF]"
                : "text-black/40 hover:bg-black/[0.06] hover:text-black/80 dark:text-white/40 dark:hover:bg-white/[0.08] dark:hover:text-white/85"
            }`}
            title="历史输入记录"
          >
            <Clock className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* 历史记录下拉列表 */}
      {open && !disabled && displayList.length > 0 && (
        <div className="absolute right-0 left-0 z-40 mt-1.5 max-h-60 overflow-y-auto rounded-xl border border-black/[0.09] bg-white/95 p-1.5 shadow-xl backdrop-blur-xl dark:border-white/[0.12] dark:bg-[#26262a]/95">
          <div className="mb-1 flex items-center justify-between px-2 py-0.5 text-[10.5px] text-black/45 dark:text-white/45">
            <span>历史输入（点击填入 · 回车直连）</span>
            <button
              type="button"
              onClick={handleClearAll}
              className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-black/45 hover:bg-black/[0.06] hover:text-[#FF3B30] dark:text-white/45 dark:hover:bg-white/[0.08]"
            >
              <Trash2 className="h-3 w-3" />
              清空
            </button>
          </div>
          {displayList.map((item) => (
            <div
              key={item}
              onClick={() => handleSelect(item)}
              className="group flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 font-mono text-xs text-black/85 hover:bg-[#007AFF]/10 hover:text-[#007AFF] dark:text-white/85 dark:hover:bg-[#0A84FF]/20 dark:hover:text-[#0A84FF]"
            >
              <span className="flex min-w-0 items-center gap-2">
                <Clock className="h-3 w-3 shrink-0 opacity-45" />
                <span className="truncate">{item}</span>
              </span>
              <button
                type="button"
                onClick={(e) => handleRemove(e, item)}
                className="shrink-0 rounded p-0.5 opacity-0 transition group-hover:opacity-100 hover:bg-black/[0.08] hover:text-[#FF3B30] dark:hover:bg-white/[0.12]"
                title="删除此条记录"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
