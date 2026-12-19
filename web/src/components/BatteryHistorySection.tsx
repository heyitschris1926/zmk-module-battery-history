/**
 * Battery History Section
 *
 * Custom Totem dual-peripheral dashboard.
 * Displays battery levels, history, and statistics
 * for both peripherals in aligned rows.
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

  // Receive battery history notifications.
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
                        ? entries[entries.length - 1]
                            .batteryLevel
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

  // Request history from all connected peripherals.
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

      const responsePayload = await service.callRPC(
        payload
      );

      if (responsePayload) {
        const response = Response.decode(
          responsePayload
        );

        if (response.error) {
          setState((prev) => ({
            ...prev,
            isLoading: false,
            error:
              response.error?.message ||
              "Unknown battery history error",
          }));

          return;
        }
      }

      setState((prev) => ({
        ...prev,
        isLoading: false,
      }));
    } catch (error) {
      console.error(
        "Failed to fetch battery history:",
        error
      );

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

  // Clear battery history.
  const clearBatteryHistory = useCallback(async () => {
    if (!zmkApp?.state.connection || !subsystem) return;

    const confirmed = window.confirm(
      "Are you sure you want to clear all battery history data from the device?"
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

      const responsePayload = await service.callRPC(
        payload
      );

      if (responsePayload) {
        const response = Response.decode(
          responsePayload
        );

        if (response.error) {
          setState((prev) => ({
            ...prev,
            isLoading: false,
            error:
              response.error?.message ||
              "Unknown error",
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
        } else {
          setState((prev) => ({
            ...prev,
            isLoading: false,
          }));
        }
      } else {
        setState((prev) => ({
          ...prev,
          isLoading: false,
        }));
      }
    } catch (error) {
      setState((prev) => ({
        ...prev,
        isLoading: false,
        error:
          error instanceof Error
            ? error.message
            : "Failed to clear battery history",
      }));
    }
  }, [zmkApp, subsystem, fetchBatteryHistory]);

  // Fetch when connected.
  useEffect(() => {
    if (
      subsystem &&
      Object.keys(state.dataBySource).length === 0 &&
      !state.isLoading
    ) {
      fetchBatteryHistory();
    }
  }, [
    subsystem,
    state.dataBySource,
    state.isLoading,
    fetchBatteryHistory,
  ]);

  if (!zmkApp) return null;

  if (!subsystem) {
    return (
      <section className="card battery-section">
        <div className="warning-message">
          <p>
            Battery History module not found on this device.
          </p>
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

      {/* Streaming progress */}
      {streamingSources.map((sourceId) => {
        const progress =
          streamingProgressBySource[sourceId];

        return (
          <div
            key={sourceId}
            className="streaming-progress"
          >
            <span className="progress-label">
              Receiving data from{" "}
              {SOURCE_NAMES[sourceId] ||
                `Source ${sourceId}`}...
            </span>

            <div className="progress-bar">
              <div
                className="progress-fill"
                style={{
                  width:
                    progress.total > 0
                      ? `${Math.min(
                          100,
                          (progress.current /
                            progress.total) * 100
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

      {/* Two-column dashboard */}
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

        {/* Row 2: Battery history graphs */}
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
                <BatteryStats
                  entries={peripheral.entries}
                />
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
          Last updated:{" "}
          {lastFetched.toLocaleTimeString()}
        </div>
      )}
    </section>
  );
}

/**
 * Battery statistics
 */
function BatteryStats({
  entries,
}: {
  entries: BatteryHistoryEntry[];
}) {
  if (entries.length < 2) {
    return (
      <div className="battery-stats">
        <h3>📊 Statistics</h3>
        <div className="stat-item stat-highlight estimated-life">
          <span className="stat-label">
            Estimated Remaining Battery Life
          </span>
          <span className="stat-value">
            Insufficient data
          </span>
        </div>
      </div>
    );
  }

  const levels = entries.map(
    (entry) => entry.batteryLevel
  );

  const minLevel = Math.min(...levels);
  const maxLevel = Math.max(...levels);

  const avgLevel = Math.round(
    levels.reduce((a, b) => a + b, 0) /
      levels.length
  );

  const firstEntry = entries[0];
  const lastEntry = entries[entries.length - 1];

  const timeDiffHours =
    (lastEntry.timestamp - firstEntry.timestamp) /
    3600;

  const levelDiff =
    firstEntry.batteryLevel -
    lastEntry.batteryLevel;

  const drainRate =
    timeDiffHours > 0
      ? levelDiff / timeDiffHours
      : 0;

  const remainingHours =
    drainRate > 0
      ? lastEntry.batteryLevel / drainRate
      : null;

  return (
    <div className="battery-stats">
      <h3>📊 Statistics</h3>

      <div className="stats-grid">

        {/* Estimated remaining battery life FIRST */}
        <div className="stat-item stat-highlight estimated-life">
          <span className="stat-label">
            Estimated Remaining Battery Life
          </span>

          <span className="stat-value">
            {remainingHours !== null &&
            remainingHours > 0
              ? remainingHours > 24
                ? `${Math.round(
                    remainingHours / 24
                  )} days`
                : `${Math.round(
                    remainingHours
                  )} hours`
              : "Insufficient data"}
          </span>
        </div>

        <div className="stat-item">
          <span className="stat-value">
            {minLevel}%
          </span>
          <span className="stat-label">
            Minimum
          </span>
        </div>

        <div className="stat-item">
          <span className="stat-value">
            {maxLevel}%
          </span>
          <span className="stat-label">
            Maximum
          </span>
        </div>

        <div className="stat-item">
          <span className="stat-value">
            {avgLevel}%
          </span>
          <span className="stat-label">
            Average
          </span>
        </div>

        <div className="stat-item">
          <span className="stat-value">
            {drainRate > 0
              ? drainRate.toFixed(1)
              : "—"}%/h
          </span>
          <span className="stat-label">
            Drain Rate
          </span>
        </div>

      </div>
    </div>
  );
}

export default BatteryHistorySection;
