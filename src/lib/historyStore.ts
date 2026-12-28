/**
 * 各工具目标主机 / 域名 / URL 的历史输入记忆（localStorage 持久化）
 * 自动去重、最新置顶，最多保留 15 条记录
 */

export type HistoryCategory = "ping" | "tcping" | "mtr" | "dns" | "http" | "cidr";

const MAX_HISTORY_ITEMS = 15;

function storageKey(category: HistoryCategory): string {
  return `netpulse_input_history_${category}_v1`;
}

export function getTargetHistory(category: HistoryCategory): string[] {
  try {
    const raw = window.localStorage.getItem(storageKey(category));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
      : [];
  } catch {
    return [];
  }
}

export function addTargetHistory(category: HistoryCategory, value: string): string[] {
  const trimmed = value.trim();
  if (!trimmed) return getTargetHistory(category);
  const existing = getTargetHistory(category).filter((item) => item !== trimmed);
  const next = [trimmed, ...existing].slice(0, MAX_HISTORY_ITEMS);
  try {
    window.localStorage.setItem(storageKey(category), JSON.stringify(next));
  } catch {
    // 忽略存储配额或隐私模式异常
  }
  return next;
}

export function removeTargetHistory(category: HistoryCategory, value: string): string[] {
  const next = getTargetHistory(category).filter((item) => item !== value);
  try {
    window.localStorage.setItem(storageKey(category), JSON.stringify(next));
  } catch {
    // 忽略异常
  }
  return next;
}

export function clearTargetHistory(category: HistoryCategory): void {
  try {
    window.localStorage.removeItem(storageKey(category));
  } catch {
    // 忽略异常
  }
}
