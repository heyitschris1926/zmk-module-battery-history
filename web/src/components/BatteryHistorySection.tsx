/**
 * Totem Battery History Section
 *
 * Dual-peripheral dashboard with conservative battery statistics.
 * Keeps the existing ZMK Studio communication protocol.
 */

import { useContext, useState, useCallback, useEffect, useRef } from "react";

import {
  ZMKAppContext,
  ZMKCustomSubsystem,
} from "@cormoran/zmk-studio-react-hook";

import {
  Request,
  Response,
  Notification,
  BatteryHistoryEntry,
} from "../proto/zmk/battery_history/battery_history";

import { BatteryHistoryChart } from "./BatteryHistoryChart";
import { BatteryIndicator } from "./BatteryIndicator";
import "./BatteryHistorySection.css";

export const BATTERY_HISTORY_SUBSYSTEM = "zmk__battery_history";

const SOURCE_NAMES: Record<number, string> = {
  0: "Central",
  1: "Peripheral 1",
  2: "Peripheral 2",
};

const PERIPHERAL_IDS = [1, 2];

interface BatteryHistoryData {
  entries: BatteryHistoryEntry[];
  currentBatteryLevel: number;
}

interface StreamingProgress {
  current: number;
  total: number;
}

interface BatteryHistoryState {
  dataBySource: Record<number, BatteryHistoryData>;
  isLoading: boolean;
  error: string | null;
  lastFetched: Date | null;
  streamingProgressBySource: Record<number, StreamingProgress>;
}

/**
 * Return the latest continuous timestamp segment.
 *
 * A timestamp decrease indicates a possible reboot.
 * We cannot reconstruct the real time between reboots,
 * so earlier segments are excluded from drain calculations.
 */
function getLatestSegment(
  entries: BatteryHistoryEntry[]
): BatteryHistoryEntry[] {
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

  return entries
    .slice(startIndex)
    .filter(
      (entry) =>
        Number.isFinite(entry.timestamp) &&
        Number.isFinite(entry.batteryLevel) &&
        entry.batteryLevel >= 0 &&
        entry.batteryLevel <= 100
    );
}

export function BatteryHistorySection() {
  const zmkApp = useContext(ZMKAppContext);

  const [state, setState] = useState<BatteryHistoryState>({
    dataBySource: {},
    isLoading: false,
    error: null,
    lastFetched: null,
    streamingProgressBySource: {},
  });

  const streamingBuffersRef =
    useRef<Record<number, BatteryHistoryEntry[]>>({});

  const subsystem = zmkApp?.findSubsystem(
    BATTERY_HISTORY_SUBSYSTEM
  );

  // Receive battery-history notifications from the dongle.
  useEffect(() => {
    if (!zmkApp || !subsystem) return;

    const unsubscribe = zmkApp.onNotification({
      type: "custom",
      subsystemIndex: subsystem.index,

      callback: (notification) => {
        if (!notification.payload) return;

        try {
          const decoded = Notification.decode(
            notification.payload
          );

          if (!decoded.batteryHistory) return;

          const entry = decoded.batteryHistory;
          const sourceId = entry.sourceId;

          if (entry.entryIndex === 0) {
            streamingBuffersRef.current[sourceId] = [];

            setState((prev) => ({
              ...prev,
              streamingProgressBySource: {
                ...prev.streamingProgressBySource,
                [sourceId]: {
                  current: 0,
                  total: entry.totalEntries,
                },
              },
            }));
          }

          if (entry.entry && entry.totalEntries > 0) {
            if (!streamingBuffersRef.current[sourceId]) {
              streamingBuffersRef.current[sourceId] = [];
            }

            streamingBuffersRef.current[sourceId].push(
              entry.entry
            );

            setState((prev) => ({
              ...prev,
              streamingProgressBySource: {
                ...prev.streamingProgressBySource,
                [sourceId]: {
                  current: entry.entryIndex + 1,
                  total: entry.totalEntries,
                },
              },
            }));
          }

          if (entry.isLast) {
            const entries = [
              ...(streamingBuffersRef.current[sourceId] || []),
            ];

            delete streamingBuffersRef.current[sourceId];

            setState((prev) => {
              const progress = {
                ...prev.streamingProgressBySource,
              };

              delete progress[sourceId];

              return {
                ...prev,
                dataBySource: {
                  ...prev.dataBySource,
                  [sourceId]: {
                    entries,
                    currentBatteryLevel:
                      entries.length > 0
                        ? entries[entries.length - 1].batteryLevel
                        : prev.dataBySource[sourceId]
                            ?.currentBatteryLevel ?? 0,
                  },
                },
                streamingProgressBySource: progress,
                lastFetched: new Date(),
              };
            });
          }
        } catch (error) {
          console.error(
            "Failed to decode battery notification:",
            error
          );
        }
      },
    });

    return unsubscribe;
  }, [zmkApp, subsystem]);

  // Fetch history from both peripherals.
  const fetchBatteryHistory = useCallback(async () => {
    if (!zmkApp?.state.connection || !subsystem) return;

    setState((prev) => ({
      ...prev,
      isLoading: true,
      error: null,
    }));

    streamingBuffersRef.current = {};

    try {
      const service = new ZMKCustomSubsystem(
        zmkApp.state.connection,
        subsystem.index
      );

      const request = Request.create({
        getHistory: {},
      });

      const payload = Request.encode(request).finish();
      const responsePayload = await service.callRPC(payload);

      if (responsePayload) {
        const response = Response.decode(responsePayload);

        if (response.error) {
          setState((prev) => ({
            ...prev,
            isLoading: false,
            error:
              response.error?.message ||
              "Unknown battery-history error",
          }));
          return;
        }
      }

      setState((prev) => ({
        ...prev,
        isLoading: false,
      }));
    } catch (error) {
      console.error("Failed to fetch battery history:", error);

      setState((prev) => ({
        ...prev,
        isLoading: false,
        streamingProgressBySource: {},
        error:
          error instanceof Error
            ? error.message
            : "Failed to request battery data",
      }));
    }
  }, [zmkApp, subsystem]);

  // Clear history only after user confirmation.
  const clearBatteryHistory = useCallback(async () => {
    if (!zmkApp?.state.connection || !subsystem) return;

    const confirmed = window.confirm(
      "Are you sure you want to clear all battery history data?"
    );

    if (!confirmed) return;

    setState((prev) => ({
      ...prev,
      isLoading: true,
      error: null,
    }));

    try {
      const service = new ZMKCustomSubsystem(
        zmkApp.state.connection,
        subsystem.index
      );

      const request = Request.create({
        clearHistory: {},
      });

      const payload = Request.encode(request).finish();
      const responsePayload = await service.callRPC(payload);

      if (responsePayload) {
        const response = Response.decode(responsePayload);

        if (response.error) {
          setState((prev) => ({
            ...prev,
            isLoading: false,
            error:
              response.error?.message || "Unknown error",
          }));
          return;
        }

        if (response.clearHistory) {
          setState((prev) => ({
            ...prev,
            dataBySource: {},
            isLoading: false,
          }));

          await fetchBatteryHistory();
          return;
        }
      }

      setState((prev) => ({
        ...prev,
        isLoading: false,
      }));
    } catch (error) {
      setState((prev) => ({
        ...prev,
        isLoading: false,
        error:
          error instanceof Error
            ? error.message
            : "Failed to clear history",
      }));
    }
  }, [zmkApp, subsystem, fetchBatteryHistory]);

  // Fetch once after connection.
  const requestedRef = useRef(false);

  useEffect(() => {
    if (!subsystem) {
      requestedRef.current = false;
      return;
    }

    if (!requestedRef.current) {
      requestedRef.current = true;
      void fetchBatteryHistory();
    }
  }, [subsystem, fetchBatteryHistory]);

  if (!zmkApp) return null;

  if (!subsystem) {
    return (
      <section className="card battery-section">
        <div className="warning-message">
          <p>Battery History module not found on this device.</p>
        </div>
      </section>
    );
  }

  const {
    dataBySource,
    isLoading,
    error,
    lastFetched,
    streamingProgressBySource,
  } = state;

  const streamingSources = Object.keys(
    streamingProgressBySource
  ).map(Number);

  const isStreaming = streamingSources.length > 0;

  return (
    <section className="card battery-section">
      <div className="section-header">
        <h2>🔋 Totem Battery Monitor</h2>

        <div className="section-actions">
          <button
            type="button"
            className="btn btn-icon"
            onClick={fetchBatteryHistory}
            disabled={isLoading || isStreaming}
            title="Refresh both batteries"
          >
            <span className={isLoading ? "spin" : ""}>
              🔄
            </span>
          </button>

          <button
            type="button"
            className="btn btn-icon btn-danger"
            onClick={clearBatteryHistory}
            disabled={isLoading || isStreaming}
            title="Clear battery history"
          >
            🗑️
          </button>
        </div>
      </div>

      <p className="totem-dashboard-description">
        Battery levels for both halves of your Totem keyboard.
      </p>

      {streamingSources.map((sourceId) => {
        const progress = streamingProgressBySource[sourceId];

        return (
          <div
            key={sourceId}
            className="streaming-progress"
          >
            <span className="progress-label">
              Receiving data from{" "}
              {SOURCE_NAMES[sourceId] || `Source ${sourceId}`}...
            </span>

            <div className="progress-bar">
              <div
                className="progress-fill"
                style={{
                  width:
                    progress.total > 0
                      ? `${Math.min(
                          100,
                          (progress.current / progress.total) * 100
                        )}%`
                      : "0%",
                }}
              />
            </div>

            <span className="progress-text">
              {progress.current} / {progress.total}
            </span>
          </div>
        );
      })}

      {error && (
        <div className="error-message">
          <p>⚠️ {error}</p>
        </div>
      )}

      <div className="totem-dashboard-grid">
        {/* Row 1: Battery percentages */}
        {PERIPHERAL_IDS.map((sourceId) => {
          const peripheral = dataBySource[sourceId];

          return (
            <div
              className="totem-dashboard-cell totem-battery-cell"
              key={`battery-${sourceId}`}
            >
              {peripheral && peripheral.entries.length > 0 ? (
                <BatteryIndicator
                  level={peripheral.currentBatteryLevel}
                  isLoading={false}
                  label={SOURCE_NAMES[sourceId]}
                />
              ) : (
                <div className="battery-unavailable">
                  <strong>{SOURCE_NAMES[sourceId]}</strong>
                  <p>Waiting for battery data...</p>
                </div>
              )}
            </div>
          );
        })}

        {/* Row 2: Battery-history graphs */}
        {PERIPHERAL_IDS.map((sourceId) => {
          const peripheral = dataBySource[sourceId];

          return (
            <div
              className="totem-dashboard-cell totem-chart-cell"
              key={`chart-${sourceId}`}
            >
              <div className="chart-section">
                <h3>
                  Battery Level Over Time
                  <br />
                  ({SOURCE_NAMES[sourceId]})
                </h3>

                <BatteryHistoryChart
                  entries={peripheral?.entries ?? []}
                />
              </div>
            </div>
          );
        })}

        {/* Row 3: Battery statistics */}
        {PERIPHERAL_IDS.map((sourceId) => {
          const peripheral = dataBySource[sourceId];

          return (
            <div
              className="totem-dashboard-cell totem-stats-cell"
              key={`stats-${sourceId}`}
            >
              {peripheral && peripheral.entries.length > 0 ? (
                <BatteryStats entries={peripheral.entries} />
              ) : (
                <p className="totem-no-stats">
                  Insufficient data
                </p>
              )}
            </div>
          );
        })}
      </div>

      {lastFetched && (
        <div className="last-updated">
          Last updated: {lastFetched.toLocaleTimeString()}
        </div>
      )}
    </section>
  );
}

/**
 * Conservative battery statistics.
 *
 * Uses only the latest uninterrupted timestamp segment.
 * Requires at least 48 hours and 5 percentage points
 * of net discharge before estimating remaining life.
 */
function BatteryStats({
  entries,
}: {
  entries: BatteryHistoryEntry[];
}) {
  const validEntries = entries.filter(
    (entry) =>
      Number.isFinite(entry.batteryLevel) &&
      entry.batteryLevel >= 0 &&
      entry.batteryLevel <= 100
  );

  const levels = validEntries.map((entry) => entry.batteryLevel);

  const minLevel =
    levels.length > 0 ? Math.min(...levels) : null;

  const maxLevel =
    levels.length > 0 ? Math.max(...levels) : null;

  const avgLevel =
    levels.length > 0
      ? Math.round(
          levels.reduce((sum, level) => sum + level, 0) /
            levels.length
        )
      : null;

  const segment = getLatestSegment(entries);

  const firstEntry = segment[0];
  const lastEntry = segment[segment.length - 1];

  const timeDiffHours =
    firstEntry && lastEntry
      ? (lastEntry.timestamp - firstEntry.timestamp) / 3600
      : 0;

  const levelDiff =
    firstEntry && lastEntry
      ? firstEntry.batteryLevel - lastEntry.batteryLevel
      : 0;

  const reliable =
    segment.length >= 2 &&
    timeDiffHours >= 48 &&
    levelDiff >= 5;

  const drainRate =
    reliable ? levelDiff / timeDiffHours : null;

  const remainingHours =
    drainRate !== null &&
    drainRate > 0 &&
    lastEntry
      ? lastEntry.batteryLevel / drainRate
      : null;

  const remainingText =
    remainingHours === null
      ? "Insufficient data"
      : remainingHours >= 24
        ? `${Math.round(remainingHours / 24)} days`
        : `${Math.round(remainingHours)} hours`;

  return (
    <div className="battery-stats">
      <h3>📊 Statistics</h3>

      <div className="stats-grid">
        <div className="stat-item stat-highlight estimated-life">
          <span className="stat-label">
            Estimated Remaining Battery Life
          </span>

          <span className="stat-value">
            {remainingText}
          </span>
        </div>

        <div className="stat-item">
          <span className="stat-value">
            {minLevel === null ? "—" : `${minLevel}%`}
          </span>
          <span className="stat-label">Minimum</span>
        </div>

        <div className="stat-item">
          <span className="stat-value">
            {maxLevel === null ? "—" : `${maxLevel}%`}
          </span>
          <span className="stat-label">Maximum</span>
        </div>

        <div className="stat-item">
          <span className="stat-value">
            {avgLevel === null ? "—" : `${avgLevel}%`}
          </span>
          <span className="stat-label">Average</span>
        </div>

        <div className="stat-item">
          <span className="stat-value">
            {drainRate === null
              ? "—"
              : `${drainRate.toFixed(2)}%/h`}
          </span>
          <span className="stat-label">Drain Rate</span>
        </div>
      </div>
    </div>
  );
}

export default BatteryHistorySection;
