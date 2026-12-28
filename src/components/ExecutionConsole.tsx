import { useState } from "react";
import { ChevronDown, ChevronUp, Terminal, Trash2 } from "lucide-react";

export interface ExecutionLogItem {
  id: string;
  time: string;
  level: "info" | "success" | "warn" | "error";
  message: string;
}

interface ExecutionConsoleProps {
  title?: string;
  statusText: string;
  running?: boolean;
  metaItems?: { label: string; value: string }[];
  logs: ExecutionLogItem[];
  onClear?: () => void;
  defaultOpen?: boolean;
}

/**
 * 统一的工具页底部「执行信息」面板（类 macOS Xcode / Console 风格）
 * 固定呈现当前工具的执行状态、引擎指标与实时滚动输出日志
 */
export function ExecutionConsole({
  title = "执行信息",
  statusText,
  running = false,
  metaItems = [],
  logs,
  onClear,
  defaultOpen = true,
}: ExecutionConsoleProps) {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <section className="mac-card shrink-0 overflow-hidden rounded-2xl">
      {/* 顶部栏 */}
      <div
        onClick={() => setOpen((v) => !v)}
        className="flex cursor-pointer select-none items-center justify-between border-b border-black/[0.06] px-4 py-2.5 dark:border-white/[0.08]"
      >
        <div className="flex items-center gap-2.5">
          <Terminal className="h-3.5 w-3.5 text-[#007AFF] dark:text-[#0A84FF]" />
          <span className="text-xs font-semibold text-black/85 dark:text-white/90">{title}</span>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-black/[0.05] px-2.5 py-0.5 text-[11px] font-medium text-black/65 dark:bg-white/[0.08] dark:text-white/70">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                running ? "animate-pulse bg-[#34C759]" : "bg-black/30 dark:bg-white/30"
              }`}
            />
            {statusText}
          </span>
        </div>

        <div className="flex items-center gap-3">
          <div className="hidden items-center gap-3 text-[11px] text-black/50 sm:flex dark:text-white/50">
            {metaItems.map((m) => (
              <span key={m.label}>
                {m.label}:{" "}
                <span className="font-mono text-black/75 dark:text-white/80">{m.value}</span>
              </span>
            ))}
          </div>

          {onClear && logs.length > 0 && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onClear();
              }}
              className="rounded-md p-1 text-black/45 hover:bg-black/[0.06] hover:text-black/80 dark:text-white/45 dark:hover:bg-white/[0.08] dark:hover:text-white/85"
              title="清空执行日志"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
          {open ? (
            <ChevronDown className="h-4 w-4 text-black/45 dark:text-white/45" />
          ) : (
            <ChevronUp className="h-4 w-4 text-black/45 dark:text-white/45" />
          )}
        </div>
      </div>

      {/* 控制台内容 */}
      {open && (
        <div className="h-32 overflow-y-auto bg-black/[0.02] px-4 py-2 font-mono text-[11.5px] leading-relaxed dark:bg-black/25">
          {logs.length === 0 ? (
            <div className="py-4 text-center font-sans text-xs text-black/40 dark:text-white/40">
              暂无执行输出，发起操作后将在此实时显示执行详情
            </div>
          ) : (
            <div className="space-y-1">
              {logs.map((item) => (
                <div key={item.id} className="flex items-start gap-2.5">
                  <span className="shrink-0 text-black/40 dark:text-white/40">{item.time}</span>
                  <span
                    className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${
                      item.level === "success"
                        ? "bg-[#34C759]"
                        : item.level === "warn"
                          ? "bg-[#FF9500]"
                          : item.level === "error"
                            ? "bg-[#FF3B30]"
                            : "bg-[#007AFF] dark:bg-[#0A84FF]"
                    }`}
                  />
                  <span
                    className={
                      item.level === "error"
                        ? "text-[#D70015] dark:text-[#FF453A]"
                        : item.level === "warn"
                          ? "text-[#C93400] dark:text-[#FF9F0A]"
                          : "text-black/80 dark:text-white/85"
                    }
                  >
                    {item.message}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
