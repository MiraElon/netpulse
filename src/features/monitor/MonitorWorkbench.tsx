import { useCallback, useEffect, useRef, useState } from "react";
import { Play, Plus, Square, Trash2 } from "lucide-react";
import { ExecutionConsole, type ExecutionLogItem } from "../../components/ExecutionConsole";
import { isTauriRuntime, probeMonitorBatch } from "../../lib/ipc";
import type { MonitorTarget } from "../../types/probe";

interface TargetRuntimeStat {
  sent: number;
  received: number;
  lost: number;
  lastMs: number | null;
  sumMs: number;
  history: (number | null)[];
  lastError: string | null;
  resolvedIp: string | null;
}

const DEFAULT_TARGETS: MonitorTarget[] = [
  { id: "m-gw", label: "本地网关", kind: "ping", host: "192.168.1.1", port: null, timeout_ms: 1500 },
  { id: "m-ali", label: "阿里 DNS", kind: "ping", host: "223.5.5.5", port: null, timeout_ms: 1500 },
  { id: "m-baidu", label: "百度 HTTPS", kind: "tcping", host: "www.baidu.com", port: 443, timeout_ms: 2000 },
  { id: "m-cf", label: "Cloudflare", kind: "ping", host: "1.1.1.1", port: null, timeout_ms: 2000 },
];

function nowTimeStr(): string {
  return new Date().toLocaleTimeString("zh-CN", { hour12: false });
}

function Sparkline({ history }: { history: (number | null)[] }) {
  const view = history.slice(-24);
  if (view.length === 0) {
    return <div className="h-8 rounded-lg bg-black/[0.03] dark:bg-white/[0.04]" />;
  }
  const valid = view.filter((v): v is number => v !== null);
  const maxVal = valid.length > 0 ? Math.max(...valid, 20) : 100;

  return (
    <div className="flex h-8 items-end gap-0.5 rounded-lg bg-black/[0.025] px-1.5 py-1 dark:bg-white/[0.04]">
      {view.map((val, idx) => {
        if (val === null) {
          return <div key={idx} className="h-full w-1.5 flex-1 rounded-xs bg-[#FF3B30]/75" title="超时" />;
        }
        const pct = Math.max(12, Math.min(100, (val / maxVal) * 100));
        const color =
          val > 120 ? "bg-[#FF9500]" : "bg-[#007AFF] dark:bg-[#0A84FF]";
        return (
          <div
            key={idx}
            className={`w-1.5 flex-1 rounded-xs transition-all ${color}`}
            style={{ height: `${pct}%` }}
            title={`${val.toFixed(1)} ms`}
          />
        );
      })}
    </div>
  );
}

export function MonitorWorkbench() {
  const [targets, setTargets] = useState<MonitorTarget[]>(DEFAULT_TARGETS);
  const [statsMap, setStatsMap] = useState<Record<string, TargetRuntimeStat>>({});
  const [intervalSec, setIntervalSec] = useState<2 | 5 | 10>(2);
  const [running, setRunning] = useState(false);
  const [rounds, setRounds] = useState(0);
  const [logs, setLogs] = useState<ExecutionLogItem[]>([]);

  // 添加表单
  const [newLabel, setNewLabel] = useState("");
  const [newKind, setNewKind] = useState<"ping" | "tcping">("ping");
  const [newHost, setNewHost] = useState("");
  const [newPort, setNewPort] = useState(443);

  const timerRef = useRef<number | null>(null);
  const targetsRef = useRef(targets);
  targetsRef.current = targets;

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

  const runOnce = useCallback(async () => {
    const active = targetsRef.current;
    if (active.length === 0) return;

    const results = await probeMonitorBatch(active);
    setRounds((r) => r + 1);

    let failedCount = 0;
    let slowCount = 0;

    setStatsMap((prev) => {
      const next = { ...prev };
      for (const res of results) {
        const cur: TargetRuntimeStat = next[res.id] ?? {
          sent: 0,
          received: 0,
          lost: 0,
          lastMs: null,
          sumMs: 0,
          history: [],
          lastError: null,
          resolvedIp: null,
        };
        const ok = res.status === "success" && res.rtt_ms !== null;
        if (ok) {
          if (res.rtt_ms! > 120) slowCount += 1;
        } else {
          failedCount += 1;
        }
        next[res.id] = {
          sent: cur.sent + 1,
          received: cur.received + (ok ? 1 : 0),
          lost: cur.lost + (ok ? 0 : 1),
          lastMs: ok ? res.rtt_ms : null,
          sumMs: cur.sumMs + (ok && res.rtt_ms ? res.rtt_ms : 0),
          history: [...cur.history.slice(-23), ok ? res.rtt_ms : null],
          lastError: ok ? null : res.error ?? res.status,
          resolvedIp: res.resolved_ip ?? cur.resolvedIp,
        };
      }
      return next;
    });

    if (failedCount > 0) {
      appendLog("error", `并发轮询完成: ${active.length - failedCount}/${active.length} 正常，${failedCount} 个目标超时/异常`);
    } else if (slowCount > 0) {
      appendLog("warn", `并发轮询完成: 全部可达，其中 ${slowCount} 个目标延迟 > 120ms`);
    } else {
      appendLog("success", `并发轮询完成: ${active.length} 个监控目标全部健康`);
    }
  }, [appendLog]);

  const stopMonitor = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    setRunning(false);
    appendLog("info", "已停止多目标并行监控");
  }, [appendLog]);

  const startMonitor = useCallback(() => {
    if (targetsRef.current.length === 0) return;
    setRunning(true);
    appendLog(
      "info",
      `启动多目标监控 (${targetsRef.current.length} 个节点 · 间隔 ${intervalSec}s)${isTauriRuntime() ? "" : " [浏览器预览模拟]"}`
    );
    void runOnce();
    timerRef.current = window.setInterval(() => {
      void runOnce();
    }, intervalSec * 1000);
  }, [appendLog, intervalSec, runOnce]);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearInterval(timerRef.current);
      }
    };
  }, []);

  const handleAddTarget = () => {
    const host = newHost.trim();
    if (!host) return;
    const item: MonitorTarget = {
      id: `m-${Date.now()}`,
      label: newLabel.trim() || host,
      kind: newKind,
      host,
      port: newKind === "tcping" ? newPort : null,
      timeout_ms: 2000,
    };
    setTargets((prev) => [...prev, item]);
    setNewLabel("");
    setNewHost("");
    appendLog("info", `已添加监控节点: ${item.label} (${item.kind.toUpperCase()} ${item.host})`);
  };

  const handleRemove = (id: string) => {
    setTargets((prev) => prev.filter((t) => t.id !== id));
    setStatsMap((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-3.5">
      {/* 顶部控制栏 */}
      <div className="mac-card shrink-0 space-y-3 rounded-2xl p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-black/90 dark:text-white/95">
              多目标并行监控看板
            </h2>
            <p className="text-xs text-black/50 dark:text-white/50">
              同步探测「局域网 → 公共 DNS → 业务站点 → 海外出口」，快速判断故障层
            </p>
          </div>

          <div className="flex items-center gap-2.5">
            <div className="inline-flex rounded-xl bg-black/[0.06] p-0.5 dark:bg-white/[0.08]">
              {([2, 5, 10] as const).map((sec) => (
                <button
                  key={sec}
                  type="button"
                  disabled={running}
                  onClick={() => setIntervalSec(sec)}
                  className={`rounded-[10px] px-2.5 py-1 font-mono text-xs font-medium transition disabled:opacity-50 ${
                    intervalSec === sec
                      ? "bg-white text-black shadow-xs dark:bg-white/[0.2] dark:text-white"
                      : "text-black/60 dark:text-white/60"
                  }`}
                >
                  {sec}s
                </button>
              ))}
            </div>

            {!running ? (
              <button
                onClick={startMonitor}
                className="flex items-center gap-1.5 rounded-full bg-[#007AFF] px-4 py-1.5 text-sm font-medium text-white shadow-sm hover:bg-[#0066D6] dark:bg-[#0A84FF]"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                开始监控
              </button>
            ) : (
              <button
                onClick={stopMonitor}
                className="flex items-center gap-1.5 rounded-full bg-[#FF3B30] px-4 py-1.5 text-sm font-medium text-white shadow-sm hover:bg-[#E02D22]"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
                停止
              </button>
            )}
          </div>
        </div>

        {/* 新增监控目标 */}
        <div className="flex flex-wrap items-center gap-2 border-t border-black/[0.06] pt-3 dark:border-white/[0.08]">
          <input
            value={newLabel}
            onChange={(e) => setNewLabel(e.target.value)}
            placeholder="节点名称（如 公司出口）"
            className="w-36 rounded-xl border border-black/[0.1] bg-white px-3 py-1.5 text-xs focus:border-[#007AFF] focus:outline-none dark:border-white/[0.12] dark:bg-black/30 dark:text-white"
          />
          <select
            value={newKind}
            onChange={(e) => setNewKind(e.target.value as "ping" | "tcping")}
            className="rounded-xl border border-black/[0.1] bg-white px-2.5 py-1.5 text-xs focus:border-[#007AFF] focus:outline-none dark:border-white/[0.12] dark:bg-black/30 dark:text-white"
          >
            <option value="ping">Ping</option>
            <option value="tcping">TCPing</option>
          </select>
          <input
            value={newHost}
            onChange={(e) => setNewHost(e.target.value)}
            placeholder="IP 或域名"
            className="min-w-[160px] flex-1 rounded-xl border border-black/[0.1] bg-white px-3 py-1.5 font-mono text-xs focus:border-[#007AFF] focus:outline-none dark:border-white/[0.12] dark:bg-black/30 dark:text-white"
          />
          {newKind === "tcping" && (
            <input
              type="number"
              min={1}
              max={65535}
              value={newPort}
              onChange={(e) => setNewPort(Number(e.target.value))}
              className="w-20 rounded-xl border border-black/[0.1] bg-white px-2.5 py-1.5 font-mono text-xs focus:border-[#007AFF] focus:outline-none dark:border-white/[0.12] dark:bg-black/30 dark:text-white"
            />
          )}
          <button
            type="button"
            onClick={handleAddTarget}
            className="flex items-center gap-1 rounded-full border border-black/[0.1] bg-white/80 px-3 py-1.5 text-xs font-medium text-black/80 hover:bg-white dark:border-white/[0.12] dark:bg-white/[0.08] dark:text-white/90"
          >
            <Plus className="h-3.5 w-3.5" />
            添加节点
          </button>
        </div>
      </div>

      {/* 节点卡片网格 */}
      <div className="min-h-0 flex-1 overflow-y-auto pr-0.5">
        <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 xl:grid-cols-3">
        {targets.map((t) => {
          const st = statsMap[t.id];
          const lossPct = st && st.sent > 0 ? (st.lost / st.sent) * 100 : 0;
          const avgMs = st && st.received > 0 ? st.sumMs / st.received : null;
          const isDown = Boolean(st && st.lastMs === null && st.sent > 0);
          const isWarn = !isDown && (lossPct > 0 || (st?.lastMs ?? 0) > 120);

          return (
            <div key={t.id} className="mac-card rounded-2xl p-4">
              <div className="mb-3 flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <span
                    className={`h-2.5 w-2.5 rounded-full ${
                      !st
                        ? "bg-black/25 dark:bg-white/25"
                        : isDown
                          ? "bg-[#FF3B30]"
                          : isWarn
                            ? "bg-[#FF9500]"
                            : "bg-[#34C759]"
                    }`}
                  />
                  <div>
                    <div className="text-sm font-semibold text-black/90 dark:text-white/95">
                      {t.label}
                    </div>
                    <div className="font-mono text-[11px] text-black/45 dark:text-white/45">
                      {t.kind.toUpperCase()} · {t.host}
                      {t.port ? `:${t.port}` : ""}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => handleRemove(t.id)}
                  className="rounded-md p-1 text-black/35 hover:bg-black/[0.06] hover:text-[#FF3B30] dark:text-white/35 dark:hover:bg-white/[0.08]"
                  title="移除节点"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>

              <div className="mb-3 grid grid-cols-3 gap-2 font-mono text-xs">
                <div>
                  <div className="font-sans text-[10.5px] text-black/45 dark:text-white/45">最新</div>
                  <div className={`font-semibold ${isDown ? "text-[#FF3B30]" : "text-black/90 dark:text-white/95"}`}>
                    {!st ? "—" : isDown ? "超时" : `${st.lastMs!.toFixed(1)} ms`}
                  </div>
                </div>
                <div>
                  <div className="font-sans text-[10.5px] text-black/45 dark:text-white/45">平均</div>
                  <div className="text-black/80 dark:text-white/85">
                    {avgMs !== null ? `${avgMs.toFixed(1)} ms` : "—"}
                  </div>
                </div>
                <div>
                  <div className="font-sans text-[10.5px] text-black/45 dark:text-white/45">丢包</div>
                  <div className={lossPct > 0 ? "font-semibold text-[#FF3B30]" : "text-[#248A3D] dark:text-[#30D158]"}>
                    {st ? `${lossPct.toFixed(1)}%` : "—"}
                  </div>
                </div>
              </div>

              <Sparkline history={st?.history ?? []} />
            </div>
          );
        })}
        </div>
      </div>

      {/* 底部执行信息 */}
      <ExecutionConsole
        title="执行信息"
        statusText={running ? "并行监控中" : rounds > 0 ? "已停止" : "就绪"}
        running={running}
        metaItems={[
          { label: "监控节点", value: String(targets.length) },
          { label: "已完成轮次", value: String(rounds) },
          { label: "轮询间隔", value: `${intervalSec}s` },
        ]}
        logs={logs}
        onClear={() => setLogs([])}
      />
    </div>
  );
}
