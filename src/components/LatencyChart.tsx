import { useEffect, useRef, useState } from "react";
import type { ProbeSample } from "../types/probe";

interface LatencyChartProps {
  samples: ProbeSample[];
  avgMs: number | null;
  dark: boolean;
  height?: number;
}

/**
 * Apple 风格轻量高性能 Canvas 实时延迟曲线图
 * - 接入 ResizeObserver，窗口拉伸/缩放时自动实时重绘
 * - 适配 Retina 高 DPI 与浅色/深色 macOS 主题
 */
export function LatencyChart({ samples, avgMs, dark, height = 220 }: LatencyChartProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [size, setSize] = useState({ width: 640, height });

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      setSize({
        width: Math.max(240, Math.floor(rect.width)),
        height: Math.max(160, Math.floor(rect.height || height)),
      });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [height]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const { width, height: h } = size;
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(h * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${h}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, h);

    const pad = { top: 16, right: 16, bottom: 24, left: 48 };
    const plotW = Math.max(10, width - pad.left - pad.right);
    const plotH = Math.max(10, h - pad.top - pad.bottom);

    const view = samples.slice(-180);
    const validRtts = view
      .map((s) => s.rtt_ms)
      .filter((v): v is number => v !== null && Number.isFinite(v));
    const maxRtt = validRtts.length > 0 ? Math.max(...validRtts, 10) * 1.22 : 100;

    const gridColor = dark ? "rgba(255, 255, 255, 0.08)" : "rgba(0, 0, 0, 0.06)";
    const labelColor = dark ? "rgba(235, 235, 245, 0.55)" : "rgba(60, 60, 67, 0.55)";
    const lineColor = dark ? "#0A84FF" : "#007AFF";

    ctx.strokeStyle = gridColor;
    ctx.fillStyle = labelColor;
    ctx.font = "11px 'SF Mono', ui-monospace, monospace";
    ctx.lineWidth = 1;

    const gridSteps = 4;
    for (let i = 0; i <= gridSteps; i++) {
      const y = pad.top + (plotH / gridSteps) * i;
      const val = maxRtt * (1 - i / gridSteps);
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(pad.left + plotW, y);
      ctx.stroke();
      ctx.fillText(`${val.toFixed(0)}ms`, 4, y + 4);
    }

    if (view.length === 0) {
      ctx.fillStyle = labelColor;
      ctx.font = "13px -apple-system, BlinkMacSystemFont, sans-serif";
      const text = "点击「开始拨测」查看实时延迟趋势";
      ctx.fillText(text, pad.left + Math.max(0, plotW / 2 - 102), pad.top + plotH / 2);
      return;
    }

    const xOf = (idx: number) =>
      view.length === 1
        ? pad.left + plotW / 2
        : pad.left + (idx / (view.length - 1)) * plotW;
    const yOf = (ms: number) =>
      pad.top + plotH - Math.min(1, Math.max(0, ms / maxRtt)) * plotH;

    // 均值虚线
    if (avgMs !== null && Number.isFinite(avgMs)) {
      const avgY = yOf(avgMs);
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = dark ? "rgba(10, 132, 255, 0.45)" : "rgba(0, 122, 255, 0.35)";
      ctx.beginPath();
      ctx.moveTo(pad.left, avgY);
      ctx.lineTo(pad.left + plotW, avgY);
      ctx.stroke();
      ctx.restore();
    }

    // 柔和面积渐变填充
    const gradient = ctx.createLinearGradient(0, pad.top, 0, pad.top + plotH);
    gradient.addColorStop(0, dark ? "rgba(10, 132, 255, 0.28)" : "rgba(0, 122, 255, 0.16)");
    gradient.addColorStop(1, dark ? "rgba(10, 132, 255, 0.0)" : "rgba(0, 122, 255, 0.0)");

    ctx.beginPath();
    let started = false;
    let firstX = pad.left;
    let lastX = pad.left;
    view.forEach((sample, idx) => {
      if (sample.status === "success" && sample.rtt_ms !== null) {
        const x = xOf(idx);
        const y = yOf(sample.rtt_ms);
        if (!started) {
          ctx.moveTo(x, y);
          firstX = x;
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
        lastX = x;
      }
    });
    if (started) {
      ctx.lineTo(lastX, pad.top + plotH);
      ctx.lineTo(firstX, pad.top + plotH);
      ctx.closePath();
      ctx.fillStyle = gradient;
      ctx.fill();
    }

    // 主折线
    ctx.strokeStyle = lineColor;
    ctx.lineWidth = 2;
    ctx.lineJoin = "round";
    ctx.beginPath();
    let penDown = false;
    view.forEach((sample, idx) => {
      if (sample.status === "success" && sample.rtt_ms !== null) {
        const x = xOf(idx);
        const y = yOf(sample.rtt_ms);
        if (!penDown) {
          ctx.moveTo(x, y);
          penDown = true;
        } else {
          ctx.lineTo(x, y);
        }
      } else {
        penDown = false;
      }
    });
    ctx.stroke();

    // 丢包/拒绝标记
    view.forEach((sample, idx) => {
      if (sample.status !== "success") {
        const x = xOf(idx);
        ctx.fillStyle = sample.status === "refused" ? "#FF9500" : "#FF3B30";
        ctx.beginPath();
        ctx.arc(x, pad.top + 6, 3.5, 0, Math.PI * 2);
        ctx.fill();
      }
    });

    ctx.fillStyle = labelColor;
    ctx.font = "11px 'SF Mono', ui-monospace, monospace";
    ctx.fillText(`#${view[0].seq}`, pad.left, h - 5);
    const lastLabel = `#${view[view.length - 1].seq}`;
    ctx.fillText(lastLabel, pad.left + plotW - lastLabel.length * 7, h - 5);
  }, [samples, avgMs, dark, size]);

  return (
    <div className="mac-card flex min-h-[220px] flex-1 flex-col rounded-2xl p-4">
      <div className="mb-2 flex shrink-0 items-center justify-between text-xs text-black/55 dark:text-white/55">
        <span className="font-medium text-black/80 dark:text-white/85">实时延迟曲线</span>
        <div className="flex items-center gap-3.5 text-[11px]">
          <span className="flex items-center gap-1.5">
            <span className="inline-block h-2 w-2 rounded-full bg-[#007AFF] dark:bg-[#0A84FF]" />
            RTT
          </span>
          <span className="flex items-center gap-1.5">
            <span className="inline-block h-2 w-2 rounded-full bg-[#FF3B30]" />
            超时/丢包
          </span>
          <span className="flex items-center gap-1.5">
            <span className="inline-block h-2 w-2 rounded-full bg-[#FF9500]" />
            端口拒绝
          </span>
        </div>
      </div>
      <div ref={containerRef} className="min-h-[160px] flex-1">
        <canvas ref={canvasRef} />
      </div>
    </div>
  );
}
