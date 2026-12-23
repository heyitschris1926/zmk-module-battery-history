/**
 * Battery History Chart
 *
 * Preserves the existing SVG appearance while handling
 * timestamp resets without inventing elapsed time.
 */

import { useState, useMemo } from "react";
import type { BatteryHistoryEntry } from "../proto/zmk/battery_history/battery_history";
import "./BatteryHistoryChart.css";

interface BatteryHistoryChartProps {
  entries: BatteryHistoryEntry[];
  startTimestamp?: number;
}

interface ChartPoint {
  x: number;
  y: number;
  entry: BatteryHistoryEntry;
  index: number;
  segment: number;
}

interface TooltipData extends ChartPoint {
  tooltipX: number;
  tooltipY: number;
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return "Time unavailable";
  }

  const totalMinutes = Math.floor(seconds / 60);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;

  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;

  return `${minutes}m`;
}

function getBatteryColor(level: number): string {
  if (level > 60) return "#22c55e";
  if (level > 30) return "#eab308";
  return "#ef4444";
}

function getBatteryColorClass(level: number): string {
  if (level > 60) return "battery-good";
  if (level > 30) return "battery-medium";
  return "battery-low";
}

export function BatteryHistoryChart({
  entries,
}: BatteryHistoryChartProps) {
  const [tooltip, setTooltip] = useState<TooltipData | null>(null);

  const chartWidth = 600;
  const chartHeight = 250;

  const padding = useMemo(
    () => ({
      top: 20,
      right: 30,
      bottom: 40,
      left: 50,
    }),
    []
  );

  const innerWidth =
    chartWidth - padding.left - padding.right;

  const innerHeight =
    chartHeight - padding.top - padding.bottom;

  /**
   * Divide history into continuous segments.
   *
   * A timestamp reset starts a new segment.
   * The chart displays the latest continuous segment
   * because the real time between reboots is unknown.
   */
  const latestSegment = useMemo(() => {
    if (entries.length === 0) return [];

    let startIndex = 0;

    for (let i = 1; i < entries.length; i++) {
      if (
        !Number.isFinite(entries[i].timestamp) ||
        entries[i].timestamp <= entries[i - 1].timestamp
      ) {
        startIndex = i;
      }
    }

    return entries.slice(startIndex).filter(
      (entry) =>
        Number.isFinite(entry.timestamp) &&
        Number.isFinite(entry.batteryLevel) &&
        entry.batteryLevel >= 0 &&
        entry.batteryLevel <= 100
    );
  }, [entries]);

  const chartData = useMemo(() => {
    if (latestSegment.length === 0) {
      return {
        points: [] as ChartPoint[],
        pathData: "",
        areaData: "",
        xLabels: [] as { x: number; label: string }[],
        yLabels: [0, 25, 50, 75, 100],
      };
    }

    const firstTimestamp = latestSegment[0].timestamp;
    const lastTimestamp =
      latestSegment[latestSegment.length - 1].timestamp;

    const timeRange =
      Math.max(1, lastTimestamp - firstTimestamp);

    const scaleX = (timestamp: number) =>
      padding.left +
      ((timestamp - firstTimestamp) / timeRange) *
        innerWidth;

    const scaleY = (level: number) =>
      padding.top +
      ((100 - level) / 100) * innerHeight;

    const points: ChartPoint[] = latestSegment.map(
      (entry, index) => ({
        x: scaleX(entry.timestamp),
        y: scaleY(entry.batteryLevel),
        entry,
        index,
        segment: 0,
      })
    );

    const pathData = points
      .map(
        (point, index) =>
          `${index === 0 ? "M" : "L"} ${point.x} ${point.y}`
      )
      .join(" ");

    const bottomY = padding.top + innerHeight;

    const areaData =
      points.length > 0
        ? `${pathData} L ${
            points[points.length - 1].x
          } ${bottomY} L ${points[0].x} ${bottomY} Z`
        : "";

    const xLabels: { x: number; label: string }[] = [];

    const labelCount = Math.min(6, latestSegment.length);

    for (let i = 0; i < labelCount; i++) {
      const index =
        labelCount === 1
          ? 0
          : Math.floor(
              (i * (latestSegment.length - 1)) /
                (labelCount - 1)
            );

      const entry = latestSegment[index];

      if (!entry) continue;

      const elapsed = entry.timestamp - firstTimestamp;

      xLabels.push({
        x: scaleX(entry.timestamp),
        label: formatDuration(elapsed),
      });
    }

    return {
      points,
      pathData,
      areaData,
      xLabels,
      yLabels: [0, 25, 50, 75, 100],
    };
  }, [latestSegment, innerWidth, innerHeight, padding]);

  if (latestSegment.length === 0) {
    return (
      <div className="chart-empty">
        <div className="chart-empty-icon">📊</div>

        <p>No battery history data available yet.</p>

        <p className="chart-empty-hint">
          Data will appear as the device records battery levels.
        </p>
      </div>
    );
  }

  const handleMouseMove =
    (point: ChartPoint) =>
    (event: React.MouseEvent<SVGCircleElement>) => {
      const rect = event.currentTarget
        .closest("svg")
        ?.getBoundingClientRect();

      if (!rect) return;

      setTooltip({
        ...point,
        tooltipX: event.clientX - rect.left,
        tooltipY: event.clientY - rect.top,
      });
    };

  const firstTimestamp = latestSegment[0].timestamp;

  return (
    <div className="chart-container">
      <svg
        viewBox={`0 0 ${chartWidth} ${chartHeight}`}
        className="battery-chart"
        preserveAspectRatio="xMidYMid meet"
      >
        <defs>
          <linearGradient
            id="areaGradient"
            x1="0%"
            y1="0%"
            x2="0%"
            y2="100%"
          >
            <stop
              offset="0%"
              stopColor="#4a90d9"
              stopOpacity="0.4"
            />
            <stop
              offset="100%"
              stopColor="#4a90d9"
              stopOpacity="0.05"
            />
          </linearGradient>

          <filter id="glow">
            <feGaussianBlur
              stdDeviation="2"
              result="coloredBlur"
            />
            <feMerge>
              <feMergeNode in="coloredBlur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {/* Horizontal grid and percentage labels */}
        {chartData.yLabels.map((level) => {
          const y =
            padding.top +
            ((100 - level) / 100) * innerHeight;

          return (
            <g key={level}>
              <line
                x1={padding.left}
                y1={y}
                x2={padding.left + innerWidth}
                y2={y}
                className="grid-line"
              />

              <text
                x={padding.left - 10}
                y={y + 4}
                className="axis-label"
                textAnchor="end"
              >
                {level}%
              </text>
            </g>
          );
        })}

        {/* Elapsed-time labels */}
        {chartData.xLabels.map((label, index) => (
          <text
            key={index}
            x={label.x}
            y={chartHeight - 10}
            className="axis-label"
            textAnchor="middle"
          >
            {label.label}
          </text>
        ))}

        {/* Original gradient area */}
        <path
          d={chartData.areaData}
          className="chart-area"
          fill="url(#areaGradient)"
        />

        {/* Original chart line */}
        <path
          d={chartData.pathData}
          className="chart-line"
          filter="url(#glow)"
        />

        {/* Original colour-coded data points */}
        {chartData.points.map((point) => (
          <circle
            key={point.index}
            cx={point.x}
            cy={point.y}
            r={4}
            className="chart-point"
            style={{
              fill: getBatteryColor(
                point.entry.batteryLevel
              ),
            }}
            onMouseEnter={handleMouseMove(point)}
            onMouseLeave={() => setTooltip(null)}
          />
        ))}

        {/* Axes */}
        <line
          x1={padding.left}
          y1={padding.top}
          x2={padding.left}
          y2={padding.top + innerHeight}
          className="axis-line"
        />

        <line
          x1={padding.left}
          y1={padding.top + innerHeight}
          x2={padding.left + innerWidth}
          y2={padding.top + innerHeight}
          className="axis-line"
        />
      </svg>

      {/* Tooltip */}
      {tooltip && (
        <div
          className="chart-tooltip"
          style={{
            left: tooltip.tooltipX + 10,
            top: tooltip.tooltipY - 10,
          }}
        >
          <div className="tooltip-level">
            <span
              className={`tooltip-indicator ${getBatteryColorClass(
                tooltip.entry.batteryLevel
              )}`}
            />

            {tooltip.entry.batteryLevel}%
          </div>

          <div className="tooltip-time">
            Elapsed:{" "}
            {formatDuration(
              tooltip.entry.timestamp - firstTimestamp
            )}
          </div>
        </div>
      )}

      {/* Existing battery-level legend */}
      <div className="chart-legend">
        <span className="legend-item">
          <span className="legend-dot battery-good" />
          Good ({">"}60%)
        </span>

        <span className="legend-item">
          <span className="legend-dot battery-medium" />
          Medium (30-60%)
        </span>

        <span className="legend-item">
          <span className="legend-dot battery-low" />
          Low ({"<"}30%)
        </span>
      </div>
    </div>
  );
}

export default BatteryHistoryChart;
