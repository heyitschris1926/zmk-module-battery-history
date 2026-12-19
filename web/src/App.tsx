/**
 * ZMK Battery History Module
 * Totem Battery Monitor with automatic USB reconnection.
 */

import { useEffect, useRef, useState } from "react";
import "./App.css";

import {
  connect as serial_connect,
} from "@zmkfirmware/zmk-studio-ts-client/transport/serial";

import {
  ZMKConnection,
} from "@cormoran/zmk-studio-react-hook";

import {
  BatteryHistorySection,
  BATTERY_HISTORY_SUBSYSTEM,
} from "./components/BatteryHistorySection";

/**
 * Web Serial API types.
 * These declarations allow TypeScript to recognize
 * previously authorized serial ports.
 */

interface SerialPort {
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;

  getInfo(): {
    usbVendorId?: number;
    usbProductId?: number;
  };

  readonly readable: ReadableStream<Uint8Array> | null;
  readonly writable: WritableStream<Uint8Array> | null;
}

interface SerialAPI {
  getPorts(): Promise<SerialPort[]>;
}

declare global {
  interface Navigator {
    serial: SerialAPI;
  }
}

export const SUBSYSTEM_IDENTIFIER =
  BATTERY_HISTORY_SUBSYSTEM;

/**
 * Connect to a previously authorized USB serial port.
 */
async function connectToAuthorizedPort(
  port: SerialPort
): ReturnType<typeof serial_connect> {
  const abortController = new AbortController();

  try {
    await port.open({ baudRate: 12500 });
  } catch (error) {
    if (
      error instanceof DOMException &&
      error.name === "NetworkError"
    ) {
      throw new Error(
        "Unable to open the Totem USB port. " +
        "Close other battery-monitoring tabs or ZMK Studio."
      );
    }

    throw error;
  }

  const info = port.getInfo();

  const label =
    `${info.usbVendorId ?? 0}:` +
    `${info.usbProductId ?? 0}`;

  const cleanup = async () => {
    try {
      await port.readable?.cancel();
    } catch {
      // Stream may already be closed.
    }

    try {
      await port.writable?.close();
    } catch {
      // Stream may already be closed.
    }

    try {
      await port.close();
    } catch {
      // Port may already be closed.
    }
  };

  abortController.signal.addEventListener(
    "abort",
    () => {
      void cleanup();
    },
    { once: true }
  );

  if (!port.readable || !port.writable) {
    await cleanup();

    throw new Error(
      "The Totem serial port did not provide readable and writable streams."
    );
  }

  return {
    label,
    abortController,
    readable: port.readable,
    writable: port.writable,
  };
}

/**
 * Disconnected screen with automatic USB reconnection.
 */
function DisconnectedScreen({
  connect,
  isLoading,
  error,
}: {
  connect: (
    transport: typeof serial_connect
  ) => void | Promise<unknown>;
  isLoading: boolean;
  error: unknown;
}) {
  const attemptedRef = useRef(false);

  const [autoStatus, setAutoStatus] = useState(
    "Checking for your Totem dongle..."
  );

  const connectRef = useRef(connect);
  connectRef.current = connect;

  useEffect(() => {
    if (attemptedRef.current) return;

    attemptedRef.current = true;

    let cancelled = false;

    async function tryAutoConnect() {
      if (!("serial" in navigator)) {
        setAutoStatus(
          "Automatic USB connection is not supported by this browser."
        );
        return;
      }

      try {
        const ports = await navigator.serial.getPorts();

        if (cancelled) return;

        if (ports.length === 0) {
          setAutoStatus(
            "No previously authorized dongle found. " +
            "Use Connect via USB once."
          );
          return;
        }

        if (ports.length > 1) {
          setAutoStatus(
            "Multiple authorized serial devices found. " +
            "Please connect manually."
          );
          return;
        }

        const port = ports[0];

        setAutoStatus(
          "Previously authorized USB device found. Connecting..."
        );

        const transport = () =>
          connectToAuthorizedPort(port);

        await connectRef.current(transport);

        if (!cancelled) {
          setAutoStatus("");
        }
      } catch (connectionError) {
        console.error(
          "Automatic Totem connection failed:",
          connectionError
        );

        if (!cancelled) {
          setAutoStatus(
            "Automatic connection failed. " +
            "You can still connect manually."
          );
        }
      }
    }

    void tryAutoConnect();

    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <section className="card connect-card">
      <div className="connect-content">
        <div className="connect-icon">⌨️</div>

        <h2>Connect Your Keyboard</h2>

        <p>
          Connect via USB serial to view battery history data.
        </p>

        {autoStatus && (
          <p className="connect-hint">
            {autoStatus}
          </p>
        )}

        {isLoading && (
          <div className="loading-indicator">
            <span className="loading-spinner"></span>
            <span>Connecting...</span>
          </div>
        )}

        {error != null && (
          <div className="error-message">
            <p>🚨 {String(error)}</p>
          </div>
        )}

        {!isLoading && (
          <button
            type="button"
            className="btn btn-primary btn-large"
            onClick={() => connect(serial_connect)}
          >
            🔌 Connect via USB
          </button>
        )}

        <p className="connect-hint">
          Make sure your keyboard is connected and
          has Studio mode enabled.
        </p>
      </div>
    </section>
  );
}

/**
 * Main application.
 */
function App() {
  return (
    <div className="app">
      <header className="app-header">
        <h1>🔋 Battery History</h1>

        <p>
          Monitor your keyboard's battery consumption over time
        </p>
      </header>

      <ZMKConnection
        renderDisconnected={({
          connect,
          isLoading,
          error,
        }) => (
          <DisconnectedScreen
            connect={connect}
            isLoading={isLoading}
            error={error}
          />
        )}

        renderConnected={({
          disconnect,
          deviceName,
        }) => (
          <>
            <section className="card device-card">
              <div className="device-status">
                <div className="device-info">
                  <span className="status-indicator connected"></span>

                  <span className="device-name">
                    {deviceName}
                  </span>
                </div>

                <button
                  type="button"
                  className="btn btn-secondary btn-small"
                  onClick={disconnect}
                >
                  Disconnect
                </button>
              </div>
            </section>

            <BatteryHistorySection />
          </>
        )}
      />

      <footer className="app-footer">
        <p>
          <strong>ZMK Battery History Module</strong>
        </p>

        <p className="footer-hint">
          Data is stored on your keyboard and fetched
          each time you connect.
        </p>
      </footer>
    </div>
  );
}

export default App;
