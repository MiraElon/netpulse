import { useCallback, useEffect, useRef, useState } from "react";
import { Copy, Play, Square } from "lucide-react";
import { ExecutionConsole, type ExecutionLogItem } from "../../components/ExecutionConsole";
import { isTauriRuntime, onMtrSnapshot, startMtr, stopProbe } from "../../lib/ipc";
import type { MtrSnapshot } from "../../types/probe";

function fmtMs(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "—";
  return val.toFixed(1);
}

function nowTimeStr(): string {
  return new Date().toLocaleTimeString("zh-CN", { hour12: false });
}

interface MtrWorkbenchProps {
  initialTarget?: string;
}

export function MtrWorkbench({ initialTarget }: MtrWorkbenchProps) {
  const [target, setTarget] = useState(initialTarget ?? "223.5.5.5");
  const [maxHops, setMaxHops] = useState(30);
  const [intervalMs, setIntervalMs] = useState(1000);
  const [timeoutMs, setTimeoutMs] = useState(1500);
  const [taskId, setTaskId] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<MtrSnapshot | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [logs, setLogs] = useState<ExecutionLogItem[]>([]);
  const lastRoundRef = useRef<number>(0);

  const appendLog = useCallback((level: ExecutionLogItem["level"], message: string) => {
    setLogs((prev) => [
      {
        id: `${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
        time: nowTimeStr(),
        level,
        message,
      },
      ...prev.slice(0, 100),
    ]);
  }, []);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void onMtrSnapshot((snap) => {
      if (taskId && snap.task_id !== taskId) return;
      setSnapshot(snap);

      if (snap.round > lastRoundRef.current) {
        lastRoundRef.current = snap.round;
        const lossyHops = snap.hops.filter((h) => h.ip && h.loss_percent > 0).length;
        const reachText = snap.reached_hop ? `已到达终点 (第 ${snap.reached_hop} 跳)` : "追踪中";
        appendLog(
          lossyHops > 0 ? "warn" : "success",
          `第 ${snap.round} 轮完成 · ${snap.hops.length} 跳 · ${reachText}${lossyHops > 0 ? ` · ${lossyHops} 跳存在丢包` : ""}`
        );
      }

      if (!snap.running && snap.task_id === taskId) {
        setTaskId(null);
        appendLog("info", `MTR 追踪任务已结束（共 ${snap.round} 轮）`);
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
    setErrorMsg(null);
    lastRoundRef.current = 0;
    const trimmed = target.trim();
    try {
      appendLog(
        "info",
        `启动 MTR 追踪 → ${trimmed} (最大 ${maxHops} 跳, 间隔 ${intervalMs}ms, 超时 ${timeoutMs}ms)${isTauriRuntime() ? "" : " [浏览器预览模拟]"}`
      );
      const id = await startMtr({
        target: trimmed,
        max_hops: maxHops,
        interval_ms: intervalMs,
        timeout_ms: timeoutMs,
        count: null,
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

  const handleCopyTable = async () => {
    if (!snapshot) return;
    const header = [
      `Start: ${new Date().toISOString()}`,
      `HOST: ${snapshot.target} (${snapshot.resolved_ip})`.padEnd(40) +
        "Loss%   Snt   Last   Avg  Best  Wrst StDev",
    ];
    const rows = snapshot.hops.map((h) => {
      const label = h.ip ? `${h.hostname ? `${h.hostname} (${h.ip})` : h.ip}` : "???";
      return (
        `${String(h.hop).padStart(2, " ")}.|-- ${label}`.padEnd(40) +
        `${h.loss_percent.toFixed(1)}%`.padStart(6) +
        String(h.sent).padStart(6) +
        fmtMs(h.last_ms).padStart(7) +
        fmtMs(h.avg_ms).padStart(6) +
        fmtMs(h.best_ms).padStart(6) +
        fmtMs(h.worst_ms).padStart(6) +
        fmtMs(h.stdev_ms).padStart(6)
      );
    });
    await navigator.clipboard.writeText([...header, ...rows].join("\n"));
    setCopied(true);
    appendLog("info", "已复制标准 MTR 纯文本对齐表格到剪贴板");
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className="space-y-4">
      {/* 参数控制卡片 */}
      <div className="mac-card rounded-2xl p-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-[200px] flex-1">
            <label className="mb-1 block text-[11px] font-medium text-black/55 dark:text-white/55">
              目标主机 / IP
            </label>
            <input
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              disabled={isRunning}
              placeholder="例如 223.5.5.5 或 cloudflare.com"
              className="w-full rounded-xl border border-black/[0.1] bg-white px-3 py-1.5 font-mono text-sm text-black/90 focus:border-[#007AFF] focus:ring-2 focus:ring-[#007AFF]/20 focus:outline-none disabled:opacity-60 dark:border-white/[0.12] dark:bg-black/30 dark:text-white/95"
            />
          </div>

          <div className="w-24">
            <label className="mb-1 block text-[11px] font-medium text-black/55 dark:text-white/55">
              最大跳数
            </label>
            <input
              type="number"
              min={1}
              max={64}
              value={maxHops}
              onChange={(e) => setMaxHops(Number(e.target.value))}
              disabled={isRunning}
              className="w-full rounded-xl border border-black/[0.1] bg-white px-3 py-1.5 font-mono text-sm text-black/90 focus:border-[#007AFF] focus:outline-none disabled:opacity-60 dark:border-white/[0.12] dark:bg-black/30 dark:text-white/95"
            />
          </div>

          <div className="w-24">
            <label className="mb-1 block text-[11px] font-medium text-black/55 dark:text-white/55">
              间隔 (ms)
            </label>
            <input
              type="number"
              min={400}
              max={30000}
              step={100}
              value={intervalMs}
              onChange={(e) => setIntervalMs(Number(e.target.value))}
              disabled={isRunning}
              className="w-full rounded-xl border border-black/[0.1] bg-white px-3 py-1.5 font-mono text-sm text-black/90 focus:border-[#007AFF] focus:outline-none disabled:opacity-60 dark:border-white/[0.12] dark:bg-black/30 dark:text-white/95"
            />
          </div>

          <div className="w-24">
            <label className="mb-1 block text-[11px] font-medium text-black/55 dark:text-white/55">
              超时 (ms)
            </label>
            <input
              type="number"
              min={200}
              max={10000}
              step={100}
              value={timeoutMs}
              onChange={(e) => setTimeoutMs(Number(e.target.value))}
              disabled={isRunning}
              className="w-full rounded-xl border border-black/[0.1] bg-white px-3 py-1.5 font-mono text-sm text-black/90 focus:border-[#007AFF] focus:outline-none disabled:opacity-60 dark:border-white/[0.12] dark:bg-black/30 dark:text-white/95"
            />
          </div>

          <div className="flex items-center gap-2">
            {!isRunning ? (
              <button
                onClick={() => void handleStart()}
                className="flex items-center gap-1.5 rounded-full bg-[#007AFF] px-4 py-1.5 text-sm font-medium text-white shadow-sm hover:bg-[#0066D6] dark:bg-[#0A84FF]"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                开始追踪
              </button>
            ) : (
              <button
                onClick={() => void handleStop()}
                className="flex items-center gap-1.5 rounded-full bg-[#FF3B30] px-4 py-1.5 text-sm font-medium text-white shadow-sm hover:bg-[#E02D22]"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
                停止
              </button>
            )}

            <button
              onClick={() => void handleCopyTable()}
              disabled={!snapshot}
              className="flex items-center gap-1.5 rounded-full border border-black/[0.1] bg-white/80 px-3.5 py-1.5 text-xs font-medium text-black/75 hover:bg-white disabled:opacity-40 dark:border-white/[0.12] dark:bg-white/[0.06] dark:text-white/80"
            >
              <Copy className="h-3.5 w-3.5" />
              {copied ? "已复制" : "复制标准表"}
            </button>
          </div>
        </div>

        {errorMsg && (
          <div className="mt-3 rounded-xl border border-[#FF3B30]/30 bg-[#FF3B30]/10 px-3 py-2 text-xs text-[#D70015] dark:text-[#FF453A]">
            {errorMsg}
          </div>
        )}
      </div>

      {/* MTR 逐跳统计表格 */}
      <div className="mac-card overflow-hidden rounded-2xl">
        <div className="overflow-x-auto">
          <table className="w-full text-left font-mono text-xs">
            <thead className="border-b border-black/[0.06] bg-black/[0.02] text-black/50 dark:border-white/[0.08] dark:bg-white/[0.03] dark:text-white/50">
              <tr>
                <th className="py-2.5 pl-4 pr-2 font-sans font-medium">Hop</th>
                <th className="px-2 py-2.5 font-sans font-medium">Host / IP</th>
                <th className="px-2 py-2.5 font-sans font-medium">ASN / 归属</th>
                <th className="px-2 py-2.5 text-right font-sans font-medium">Loss%</th>
                <th className="px-2 py-2.5 text-right font-sans font-medium">Snt</th>
                <th className="px-2 py-2.5 text-right font-sans font-medium">Last</th>
                <th className="px-2 py-2.5 text-right font-sans font-medium">Avg</th>
                <th className="px-2 py-2.5 text-right font-sans font-medium">Best</th>
                <th className="px-2 py-2.5 text-right font-sans font-medium">Wrst</th>
                <th className="py-2.5 pl-2 pr-4 text-right font-sans font-medium">StDev</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-black/[0.05] dark:divide-white/[0.06]">
              {snapshot?.hops.map((h) => {
                const isUnknown = !h.ip;
                const lossWarn = !isUnknown && h.loss_percent > 0;
                return (
                  <tr key={h.hop} className="hover:bg-black/[0.02] dark:hover:bg-white/[0.03]">
                    <td className="py-2.5 pl-4 pr-2 text-black/45 dark:text-white/45">{h.hop}</td>
                    <td className="px-2 py-2.5">
                      {isUnknown ? (
                        <span className="text-black/35 dark:text-white/35">* * * (无响应)</span>
                      ) : (
                        <div>
                          <div className="font-semibold text-black/85 dark:text-white/90">
                            {h.ip}
                          </div>
                          {h.hostname && (
                            <div className="text-[10.5px] text-black/45 dark:text-white/45">
                              {h.hostname}
                            </div>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="px-2 py-2.5 font-sans text-[11px] text-black/55 dark:text-white/55">
                      {h.asn || h.location
                        ? [h.asn, h.location].filter(Boolean).join(" · ")
                        : "—"}
                    </td>
                    <td
                      className={`px-2 py-2.5 text-right font-semibold ${
                        lossWarn
                          ? "text-[#D70015] dark:text-[#FF453A]"
                          : isUnknown
                            ? "text-black/35 dark:text-white/35"
                            : "text-[#248A3D] dark:text-[#30D158]"
                      }`}
                    >
                      {h.loss_percent.toFixed(1)}%
                    </td>
                    <td className="px-2 py-2.5 text-right text-black/70 dark:text-white/75">
                      {h.sent}
                    </td>
                    <td className="px-2 py-2.5 text-right text-black/85 dark:text-white/90">
                      {fmtMs(h.last_ms)}
                    </td>
                    <td className="px-2 py-2.5 text-right text-black/85 dark:text-white/90">
                      {fmtMs(h.avg_ms)}
                    </td>
                    <td className="px-2 py-2.5 text-right text-black/60 dark:text-white/60">
                      {fmtMs(h.best_ms)}
                    </td>
                    <td className="px-2 py-2.5 text-right text-black/60 dark:text-white/60">
                      {fmtMs(h.worst_ms)}
                    </td>
                    <td className="py-2.5 pl-2 pr-4 text-right text-black/60 dark:text-white/60">
                      {fmtMs(h.stdev_ms)}
                    </td>
                  </tr>
                );
              })}
              {!snapshot && (
                <tr>
                  <td
                    colSpan={10}
                    className="py-10 text-center font-sans text-xs text-black/45 dark:text-white/45"
                  >
                    点击「开始追踪」查看逐跳路由延迟与丢包分布
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 底部执行信息 */}
      <ExecutionConsole
        title="执行信息"
        statusText={isRunning ? "追踪运行中" : snapshot ? "已停止" : "就绪"}
        running={isRunning}
        metaItems={[
          { label: "模式", value: "ICMP (免 Root)" },
          { label: "轮次", value: String(snapshot?.round ?? 0) },
          { label: "终点跳数", value: snapshot?.reached_hop ? String(snapshot.reached_hop) : "—" },
        ]}
        logs={logs}
        onClear={() => setLogs([])}
      />
    </div>
  );
}
