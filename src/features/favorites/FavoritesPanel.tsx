import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowUpRight, Plus, Star, Trash2 } from "lucide-react";
import { ExecutionConsole, type ExecutionLogItem } from "../../components/ExecutionConsole";
import { deleteFavorite, isTauriRuntime, listFavorites, saveFavorite } from "../../lib/ipc";
import type { FavoriteKind, FavoriteTarget } from "../../types/probe";

interface FavoritesPanelProps {
  onLaunch: (fav: FavoriteTarget) => void;
}

function nowTimeStr(): string {
  return new Date().toLocaleTimeString("zh-CN", { hour12: false });
}

export function FavoritesPanel({ onLaunch }: FavoritesPanelProps) {
  const [items, setItems] = useState<FavoriteTarget[]>([]);
  const [groupFilter, setGroupFilter] = useState<string>("全部");
  const [logs, setLogs] = useState<ExecutionLogItem[]>([]);

  // 新增表单
  const [label, setLabel] = useState("");
  const [groupName, setGroupName] = useState("常用目标");
  const [kind, setKind] = useState<FavoriteKind>("ping");
  const [target, setTarget] = useState("");
  const [port, setPort] = useState(443);

  const appendLog = useCallback((level: ExecutionLogItem["level"], message: string) => {
    setLogs((prev) => [
      {
        id: `${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
        time: nowTimeStr(),
        level,
        message,
      },
      ...prev.slice(0, 60),
    ]);
  }, []);

  const load = useCallback(async () => {
    const list = await listFavorites();
    setItems(list);
    appendLog(
      "info",
      `已加载 ${list.length} 条收藏目标${isTauriRuntime() ? " (SQLite)" : " (浏览器本地存储)"}`
    );
  }, [appendLog]);

  useEffect(() => {
    void load();
  }, [load]);

  const groups = useMemo(() => {
    const unique = Array.from(new Set(items.map((i) => i.group_name)));
    return ["全部", ...unique];
  }, [items]);

  const filtered = useMemo(() => {
    if (groupFilter === "全部") return items;
    return items.filter((i) => i.group_name === groupFilter);
  }, [items, groupFilter]);

  const handleSave = async () => {
    const t = target.trim();
    if (!t) return;
    const fav: FavoriteTarget = {
      id: `fav-${Date.now()}`,
      group_name: groupName.trim() || "默认分组",
      label: label.trim() || t,
      kind,
      target: t,
      port: kind === "tcping" ? port : null,
      created_at_ms: Date.now(),
    };
    await saveFavorite(fav);
    setLabel("");
    setTarget("");
    const updated = await listFavorites();
    setItems(updated);
    appendLog("success", `已保存收藏「${fav.label}」→ ${fav.kind.toUpperCase()} ${fav.target}`);
  };

  const handleDelete = async (id: string, name: string) => {
    await deleteFavorite(id);
    const updated = await listFavorites();
    setItems(updated);
    appendLog("info", `已删除收藏「${name}」`);
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-3.5">
      {/* 新增收藏卡片 */}
      <div className="mac-card shrink-0 space-y-3 rounded-2xl p-4">
        <div className="flex flex-wrap items-end gap-2.5">
          <div className="w-32">
            <label className="mb-1 block text-[11px] font-medium text-black/55 dark:text-white/55">
              分组
            </label>
            <input
              value={groupName}
              onChange={(e) => setGroupName(e.target.value)}
              placeholder="如 生产机房"
              className="w-full rounded-xl border border-black/[0.1] bg-white px-3 py-1.5 text-xs focus:border-[#007AFF] focus:outline-none dark:border-white/[0.12] dark:bg-black/30 dark:text-white"
            />
          </div>
          <div className="w-36">
            <label className="mb-1 block text-[11px] font-medium text-black/55 dark:text-white/55">
              名称
            </label>
            <input
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="如 上海网关"
              className="w-full rounded-xl border border-black/[0.1] bg-white px-3 py-1.5 text-xs focus:border-[#007AFF] focus:outline-none dark:border-white/[0.12] dark:bg-black/30 dark:text-white"
            />
          </div>
          <div className="w-28">
            <label className="mb-1 block text-[11px] font-medium text-black/55 dark:text-white/55">
              工具类型
            </label>
            <select
              value={kind}
              onChange={(e) => setKind(e.target.value as FavoriteKind)}
              className="w-full rounded-xl border border-black/[0.1] bg-white px-2.5 py-1.5 text-xs focus:border-[#007AFF] focus:outline-none dark:border-white/[0.12] dark:bg-black/30 dark:text-white"
            >
              <option value="ping">Ping</option>
              <option value="tcping">TCPing</option>
              <option value="mtr">MTR</option>
              <option value="http">HTTP</option>
            </select>
          </div>
          <div className="min-w-[180px] flex-1">
            <label className="mb-1 block text-[11px] font-medium text-black/55 dark:text-white/55">
              目标地址 / URL
            </label>
            <input
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              placeholder="如 114.114.114.114"
              className="w-full rounded-xl border border-black/[0.1] bg-white px-3 py-1.5 font-mono text-xs focus:border-[#007AFF] focus:outline-none dark:border-white/[0.12] dark:bg-black/30 dark:text-white"
            />
          </div>
          {kind === "tcping" && (
            <div className="w-20">
              <label className="mb-1 block text-[11px] font-medium text-black/55 dark:text-white/55">
                端口
              </label>
              <input
                type="number"
                min={1}
                max={65535}
                value={port}
                onChange={(e) => setPort(Number(e.target.value))}
                className="w-full rounded-xl border border-black/[0.1] bg-white px-2.5 py-1.5 font-mono text-xs focus:border-[#007AFF] focus:outline-none dark:border-white/[0.12] dark:bg-black/30 dark:text-white"
              />
            </div>
          )}
          <button
            type="button"
            onClick={() => void handleSave()}
            className="flex items-center gap-1 rounded-full bg-[#007AFF] px-4 py-1.5 text-xs font-medium text-white hover:bg-[#0066D6] dark:bg-[#0A84FF]"
          >
            <Plus className="h-3.5 w-3.5" />
            添加收藏
          </button>
        </div>

        {/* 分组筛选胶囊 */}
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          {groups.map((g) => (
            <button
              key={g}
              type="button"
              onClick={() => setGroupFilter(g)}
              className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                groupFilter === g
                  ? "bg-[#007AFF] text-white dark:bg-[#0A84FF]"
                  : "bg-black/[0.05] text-black/65 hover:bg-black/[0.09] dark:bg-white/[0.08] dark:text-white/70"
              }`}
            >
              {g}
            </button>
          ))}
        </div>
      </div>

      {/* 收藏列表网格 */}
      <div className="min-h-0 flex-1 overflow-y-auto pr-0.5">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        {filtered.map((fav) => (
          <div
            key={fav.id}
            className="mac-card flex items-center justify-between gap-3 rounded-2xl p-4"
          >
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#FFCC00]/20 text-[#B25000] dark:text-[#FFD60A]">
                <Star className="h-4 w-4 fill-current" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="truncate text-sm font-semibold text-black/90 dark:text-white/95">
                    {fav.label}
                  </span>
                  <span className="rounded-full bg-black/[0.06] px-2 py-0.5 text-[10px] text-black/55 dark:bg-white/[0.1] dark:text-white/60">
                    {fav.group_name}
                  </span>
                </div>
                <div className="truncate font-mono text-xs text-black/50 dark:text-white/50">
                  {fav.kind.toUpperCase()} · {fav.target}
                  {fav.port ? `:${fav.port}` : ""}
                </div>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => onLaunch(fav)}
                className="inline-flex items-center gap-1 rounded-full bg-[#007AFF]/12 px-3 py-1 text-xs font-medium text-[#007AFF] hover:bg-[#007AFF]/20 dark:bg-[#0A84FF]/20 dark:text-[#0A84FF]"
              >
                一键拨测
                <ArrowUpRight className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => void handleDelete(fav.id, fav.label)}
                className="rounded-md p-1.5 text-black/35 hover:bg-black/[0.06] hover:text-[#FF3B30] dark:text-white/35 dark:hover:bg-white/[0.08]"
                title="删除"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        ))}
        {filtered.length === 0 && (
          <div className="mac-card col-span-full rounded-2xl py-10 text-center text-xs text-black/45 dark:text-white/45">
            该分组下暂无收藏目标
          </div>
        )}
        </div>
      </div>

      {/* 底部执行信息 */}
      <ExecutionConsole
        title="执行信息"
        statusText="已同步"
        metaItems={[
          { label: "收藏总数", value: String(items.length) },
          { label: "当前分组", value: groupFilter },
        ]}
        logs={logs}
        onClear={() => setLogs([])}
      />
    </div>
  );
}
