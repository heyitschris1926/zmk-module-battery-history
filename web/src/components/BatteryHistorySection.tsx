/**
 * Totem Battery History Section
 *
 * Dual-peripheral dashboard.
 * Battery-life estimates use only data stored on the keyboard,
 * and account for timestamp resets, charging, and whole-number readings.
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

/* ==================================================
   Battery estimation
   ================================================== */

// A rise of this many points above a session's low point means it was charged.
const CHARGE_RISE = 3;

// Sessions shorter than this are too short to contribute.
const MIN_SESSION_HOURS = 1;

// Total observed time needed before showing any estimate.
const MIN_TOTAL_HOURS = 12;

interface SessionPoint {
  hours: number;
  level: number;
}

interface BatteryEstimate {
  observedHours: number;
  sessions: number;
  drop: number;
  uncertainty: number;
  currentLevel: number;
}

function isValidEntry(entry: BatteryHistoryEntry): boolean {
  return (
    Number.isFinite(entry.timestamp) &&
    Number.isFinite(entry.batteryLevel) &&
    entry.batteryLevel >= 0 &&
    entry.batteryLevel <= 100
  );
}

/**
 * Split history into discharge sessions.
 * A new session starts on a timestamp reset (reboot)
 * or when the battery rises noticeably (charging).
 */
function splitIntoSessions(
  entries: BatteryHistoryEntry[]
): SessionPoint[][] {
  const sessions: SessionPoint[][] = [];
  let current: SessionPoint[] = [];
  let previousTimestamp: number | null = null;
  let sessionMinimum = Infinity;

  for (const entry of entries) {
    if (!isValidEntry(entry)) continue;

    const reset =
      previousTimestamp !== null &&
      entry.timestamp <= previousTimestamp;

    const charged =
      current.length > 0 &&
      entry.batteryLevel - sessionMinimum >= CHARGE_RISE;

    if (reset || charged) {
      if (current.length > 0) sessions.push(current);
      current = [];
      sessionMinimum = Infinity;
    }

    current.push({
      hours: entry.timestamp / 3600,
      level: entry.batteryLevel,
    });

    sessionMinimum = Math.min(sessionMinimum, entry.batteryLevel);
    previousTimestamp = entry.timestamp;
  }

  if (current.length > 0) sessions.push(current);

  return sessions;
}

/**
 * Fit a straight line through a session's readings.
 * Returns the session length and the fitted battery drop.
 */
function measureSession(points: SessionPoint[]): {
  hours: number;
  drop: number;
} {
  if (points.length < 2) return { hours: 0, drop: 0 };

  const duration =
    points[points.length - 1].hours - points[0].hours;

  if (duration <= 0) return { hours: 0, drop: 0 };

  const meanTime =
    points.reduce((sum, p) => sum + p.hours, 0) / points.length;

  const meanLevel =
    points.reduce((sum, p) => sum + p.level, 0) / points.length;

  let numerator = 0;
  let denominator = 0;

  for (const p of points) {
    numerator += (p.hours - meanTime) * (p.level - meanLevel);
    denominator += (p.hours - meanTime) ** 2;
  }

  const slopePerHour =
    denominator > 0 ? numerator / denominator : 0;

  return {
    hours: duration,
    drop: -slopePerHour * duration,
  };
}

function estimateBattery(
  entries: BatteryHistoryEntry[]
): BatteryEstimate | null {
  const validEntries = entries.filter(isValidEntry);

  if (validEntries.length === 0) return null;

  const currentLevel =
    validEntries[validEntries.length - 1].batteryLevel;

  let observedHours = 0;
  let drop = 0;
  let sessions = 0;

  for (const session of splitIntoSessions(entries)) {
    const result = measureSession(session);

    if (result.hours < MIN_SESSION_HOURS) continue;

    observedHours += result.hours;
    drop += result.drop;
    sessions += 1;
  }

  // Whole-number readings: about ±1 point of uncertainty,
  // plus a little more for each additional session.
  const uncertainty =
    sessions > 0 ? 1 + 0.5 * (sessions - 1) : 1;

  return {
    observedHours,
    sessions,
    drop: Math.max(0, drop),
    uncertainty,
    currentLevel,
  };
}

function formatLife(hours: number): string {
  if (!Number.isFinite(hours) || hours >= 24 * 365) {
    return "1+ year";
  }

  if (hours >= 48) return `${Math.round(hours / 24)} days`;

  return `${Math.max(1, Math.round(hours))} hours`;
}

function formatRate(rate: number): string {
  return rate < 0.1 ? rate.toFixed(3) : rate.toFixed(2);
}

/* ==================================================
   Main section
   ================================================== */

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

    
