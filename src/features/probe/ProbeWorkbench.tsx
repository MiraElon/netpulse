import { useCallback, useEffect, useRef, useState } from "react";
import { Copy, Play, Square } from "lucide-react";
import { ExecutionConsole, type ExecutionLogItem } from "../../components/ExecutionConsole";
import { LatencyChart } from "../../components/LatencyChart";
import { TargetInput } from "../../components/TargetInput";
import { addTargetHistory } from "../../lib/historyStore";
import { isTauriRuntime, onProbeSnapshot, startPing, startTcping, stopProbe } from "../../lib/ipc";
import type { ProbeSnapshot } from "../../types/probe";

interface ProbeWorkbenchProps {
  mode: "ping" | "tcping";
  dark: boolean;
  initialTarget?: string;
  initialPort?: number | null;
}

function fmtMs(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "—";
  return `${val.toFixed(2)} ms`;
}

function nowTimeStr(): string {
  return new Date().toLocaleTimeString("zh-CN", { hour12: false });
}

export function ProbeWorkbench({ mode, dark, initialTarget, initialPort }: ProbeWorkbenchProps) {
  const [target, setTarget] = useState(
    initialTarget ?? (mode === "ping" ? "223.5.5.5" : "www.baidu.com")
  );
  const [port, setPort] = useState(initialPort ?? 443);
  const [intervalMs, setIntervalMs] = useState(1000);
  const [timeoutMs, setTimeoutMs] = useState(2000);
  const [countInput, setCountInput] = useState("");
  const [taskId, setTaskId] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<ProbeSnapshot | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [historyVersion, setHistoryVersion] = useState(0);
  const [logs, setLogs] = useState<ExecutionLogItem[]>([]);
  const lastLoggedSeqRef = useRef<number>(0);

  const appendLog = useCallback((level: ExecutionLogItem["level"], message: string) => {
    setLogs((prev) => {
      const next: ExecutionLogItem[] = [
        {
          id: `${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
          time: nowTimeStr(),
          level,
          message,
        },
        ...prev,
      ];
      return next.slice(0, 120);
    });
  }, []);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void onProbeSnapshot((snap) => {
      setSnapshot((prev) => {
        if (taskId && snap.task_id !== taskId) return prev;
        return snap;
      });

      if (!taskId || snap.task_id === taskId) {
        const latest = snap.recent_samples[snap.recent_samples.length - 1];
        if (latest && latest.seq > lastLoggedSeqRef.current) {
          lastLoggedSeqRef.current = latest.seq;
          const ipLabel = latest.target_ip ?? snap.resolved_ip ?? snap.target;
          if (latest.status === "success") {
            const ttlText = latest.ttl !== null ? ` · TTL=${latest.ttl}` : "";
            appendLog(
              "success",
              `#${latest.seq} 来自 ${ipLabel}: RTT=${fmtMs(latest.rtt_ms)}${ttlText}`
            );
          } else if (latest.status === "refused") {
            appendLog("warn", `#${latest.seq} ${ipLabel}: 端口拒绝 (RST) · ${latest.error ?? ""}`);
          } else {
            appendLog("error", `#${latest.seq} ${ipLabel}: ${latest.error ?? "请求超时"}`);
          }
        }

        if (!snap.running && snap.task_id === taskId) {
          setTaskId(null);
          appendLog(
            "info",
            `任务已结束 — 共发送 ${snap.stats.sent} 包，成功 ${snap.stats.received}，丢包率 ${snap.stats.loss_percent.toFixed(2)}%，平均延迟 ${fmtMs(snap.stats.avg_ms)}`
          );
        }
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      if (unlisten) unlisten();
    };
  }, [taskId, appendLog]);

  const isRunning = Boolean(taskId && snapshot?.running !== false);

  const handleStart = async () => {
    const trimmedTarget = target.trim();
    if (!trimmedTarget) {
      setErrorMsg("请输入目标主机或 IP 地址");
      return;
    }
    setErrorMsg(null);
    lastLoggedSeqRef.current = 0;
    addTargetHistory(mode, trimmedTarget);
    setHistoryVersion((v) => v + 1);

    const parsedCount = countInput.trim() === "" ? null : Math.max(1, Number(countInput));
    try {
      appendLog(
        "info",
        `启动 ${mode.toUpperCase()} 任务 → ${trimmedTarget}${mode === "tcping" ? `:${port}` : ""} (间隔 ${intervalMs}ms, 超时 ${timeoutMs}ms, 次数 ${parsedCount ?? "持续"})${isTauriRuntime() ? "" : " [浏览器预览模拟]"}`
      );
      const id =
        mode === "ping"
          ? await startPing({
              target: trimmedTarget,
              interval_ms: intervalMs,
              timeout_ms: timeoutMs,
              payload_bytes: 56,
              count: parsedCount,
            })
          : await startTcping({
              target: trimmedTarget,
              port,
              interval_ms: intervalMs,
              timeout_ms: timeoutMs,
              count: parsedCount,
            });
      setTaskId(id);
      setSnapshot(null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMsg(msg);
      appendLog("error", `启动失败: ${msg}`);
    }
  };

  const handleStop = async () => {
    if (!taskId) return;
    try {
      await stopProbe(taskId);
      appendLog("info", `已发送停止信号 (Task ${taskId.slice(0, 8)})`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMsg(msg);
      appendLog("error", `停止失败: ${msg}`);
    } finally {
      setTaskId(null);
    }
  };

  const handleCopyReport = async () => {
    if (!snapshot) return;
    const { stats } = snapshot;
    const md = [
      `### NetPulse ${mode.toUpperCase()} 拨测报告`,
      `- 目标: \`${snapshot.target}\`${snapshot.port ? `:${snapshot.port}` : ""} (IP: ${snapshot.resolved_ip ?? "—"})`,
      `- 发包/成功/丢包: ${stats.sent} / ${stats.received} / ${stats.lost} (${stats.loss_percent.toFixed(2)}%)`,
      `- 延迟 (Min / Avg / Max / StDev): ${fmtMs(stats.min_ms)} / ${fmtMs(stats.avg_ms)} / ${fmtMs(stats.max_ms)} / ${fmtMs(stats.stdev_ms)}`,
    ].join("\n");
    await navigator.clipboard.writeText(md);
    setCopied(true);
    appendLog("info", "已复制 Markdown 格式拨测报告到剪贴板");
    setTimeout(() => setCopied(false), 1800);
  };

  const stats = snapshot?.stats;

  return (
    <div className="flex h-full min-h-0 flex-col gap-3.5">
      {/* 参数控制卡片 */}
      <div className="mac-card shrink-0 rounded-2xl p-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-[220px] flex-1">
            <label className="mb-1 block text-[11px] font-medium text-black/55 dark:text-white/55">
              目标主机 / IP（支持历史记录与回车直连）
            </label>
            <TargetInput
              category={mode}
              value={target}
              onChange={setTarget}
              onEnter={() => {
                if (!isRunning) void handleStart();
              }}
              disabled={isRunning}
              historyVersion={historyVersion}
              placeholder="例如 223.5.5.5 或 example.com"
            />
          </div>

          {mode === "tcping" && (
            <div className="w-22">
              <label className="mb-1 block text-[11px] font-medium text-black/55 dark:text-white/55">
                端口
              </label>
              <input
                type="number"
                min={1}
                max={65535}
                value={port}
                onChange={(e) => setPort(Number(e.target.value))}
                disabled={isRunning}
                className="w-full rounded-xl border border-black/[0.1] bg-white px-2.5 py-1.5 font-mono text-sm text-black/90 focus:border-[#007AFF] focus:outline-none disabled:opacity-60 dark:border-white/[0.12] dark:bg-black/30 dark:text-white/95"
              />
            </div>
          )}

          <div className="w-24">
            <label className="mb-1 block text-[11px] font-medium text-black/55 dark:text-white/55">
              间隔 (ms)
            </label>
            <input
              type="number"
              min={100}
              max={60000}
              step={100}
              value={intervalMs}
              onChange={(e) => setIntervalMs(Number(e.target.value))}
              disabled={isRunning}
              className="w-full rounded-xl border border-black/[0.1] bg-white px-2.5 py-1.5 font-mono text-sm text-black/90 focus:border-[#007AFF] focus:outline-none disabled:opacity-60 dark:border-white/[0.12] dark:bg-black/30 dark:text-white/95"
            />
          </div>

          <div className="w-24">
            <label className="mb-1 block text-[11px] font-medium text-black/55 dark:text-white/55">
              超时 (ms)
            </label>
            <input
              type="number"
              min={100}
              max={30000}
              step={100}
              value={timeoutMs}
              onChange={(e) => setTimeoutMs(Number(e.target.value))}
              disabled={isRunning}
              className="w-full rounded-xl border border-black/[0.1] bg-white px-2.5 py-1.5 font-mono text-sm text-black/90 focus:border-[#007AFF] focus:outline-none disabled:opacity-60 dark:border-white/[0.12] dark:bg-black/30 dark:text-white/95"
            />
          </div>

          <div className="w-22">
            <label className="mb-1 block text-[11px] font-medium text-black/55 dark:text-white/55">
              次数
            </label>
            <input
              type="number"
              min={1}
              value={countInput}
              onChange={(e) => setCountInput(e.target.value)}
              disabled={isRunning}
              placeholder="持续"
              className="w-full rounded-xl border border-black/[0.1] bg-white px-2.5 py-1.5 font-mono text-sm text-black/90 focus:border-[#007AFF] focus:outline-none disabled:opacity-60 dark:border-white/[0.12] dark:bg-black/30 dark:text-white/95"
            />
          </div>

          <div className="flex items-center gap-2">
            {!isRunning ? (
              <button
                onClick={() => void handleStart()}
                className="flex items-center gap-1.5 rounded-full bg-[#007AFF] px-4 py-1.5 text-sm font-medium text-white shadow-sm hover:bg-[#0066D6] active:scale-[0.98] dark:bg-[#0A84FF] dark:hover:bg-[#0070E0]"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                开始拨测
              </button>
            ) : (
              <button
                onClick={() => void handleStop()}
                className="flex items-center gap-1.5 rounded-full bg-[#FF3B30] px-4 py-1.5 text-sm font-medium text-white shadow-sm hover:bg-[#E02D22] active:scale-[0.98]"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
                停止
              </button>
            )}

            <button
              onClick={() => void handleCopyReport()}
              disabled={!snapshot}
              className="flex items-center gap-1.5 rounded-full border border-black/[0.1] bg-white/80 px-3.5 py-1.5 text-xs font-medium text-black/75 hover:bg-white disabled:opacity-40 dark:border-white/[0.12] dark:bg-white/[0.06] dark:text-white/80 dark:hover:bg-white/[0.12]"
            >
              <Copy className="h-3.5 w-3.5" />
              {copied ? "已复制" : "复制报告"}
            </button>
          </div>
        </div>

        {errorMsg && (
          <div className="mt-3 rounded-xl border border-[#FF3B30]/30 bg-[#FF3B30]/10 px-3 py-2 text-xs text-[#D70015] dark:text-[#FF453A]">
            {errorMsg}
          </div>
        )}
      </div>

      {/* 6 项核心指标卡片 */}
      <div className="grid shrink-0 grid-cols-2 gap-3 md:grid-cols-6">
        {[
          { label: "最新延迟", value: fmtMs(stats?.last_ms) },
          { label: "平均延迟", value: fmtMs(stats?.avg_ms) },
          { label: "最小延迟", value: fmtMs(stats?.min_ms) },
          { label: "最大延迟", value: fmtMs(stats?.max_ms) },
          { label: "抖动 (StDev)", value: fmtMs(stats?.stdev_ms) },
          {
            label: "丢包率",
            value: stats ? `${stats.loss_percent.toFixed(1)}% (${stats.lost}/${stats.sent})` : "—",
            warn: Boolean(stats && stats.loss_percent > 0),
          },
        ].map((card) => (
          <div key={card.label} className="mac-card rounded-2xl px-3.5 py-2.5">
            <div className="text-[11px] text-black/45 dark:text-white/45">{card.label}</div>
            <div
              className={`mt-0.5 font-mono text-sm font-semibold ${
                card.warn
                  ? "text-[#D70015] dark:text-[#FF453A]"
                  : "text-black/90 dark:text-white/95"
              }`}
            >
              {card.value}
            </div>
          </div>
        ))}
      </div>

      {/* 实时曲线图（自适应撑满中间空间） */}
      <LatencyChart
        samples={snapshot?.recent_samples ?? []}
        avgMs={stats?.avg_ms ?? null}
        dark={dark}
      />

      {/* 页面底部：统一「执行信息」面板 */}
      <ExecutionConsole
        title="执行信息"
        statusText={isRunning ? "拨测运行中" : snapshot ? "已停止" : "就绪"}
        running={isRunning}
        metaItems={[
          { label: "时钟", value: "Monotonic" },
          { label: "缓存样本", value: `${snapshot?.recent_samples.length ?? 0}/2000` },
          { label: "解析 IP", value: snapshot?.resolved_ip ?? "—" },
          { label: "落盘丢弃", value: String(snapshot?.dropped_storage_samples ?? 0) },
        ]}
        logs={logs}
        onClear={() => setLogs([])}
      />
    </div>
  );
}
