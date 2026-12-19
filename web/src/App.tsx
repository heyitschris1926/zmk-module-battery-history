/**
 * Totem Battery Monitor
 *
 * Automatic USB serial reconnection.
 *
 * Features:
 * - Remembers the last successfully connected serial port
 * - Attempts automatic reconnection on page load
 * - Supports multiple authorized serial ports
 * - Preserves manual USB connection
 * - Preserves the existing battery dashboard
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

export const SUBSYSTEM_IDENTIFIER =
  BATTERY_HISTORY_SUBSYSTEM;

/* --------------------------------------------------
   Web Serial types
-------------------------------------------------- */

interface TotemSerialPort {
  open(options: { baudRate: number }): Promise<void>;

  close(): Promise<void>;

  getInfo(): {
    usbVendorId?: number;
    usbProductId?: number;
  };

  readonly readable: ReadableStream<Uint8Array> | null;

  readonly writable: WritableStream<Uint8Array> | null;
}

interface TotemSerialAPI {
  getPorts(): Promise<TotemSerialPort[]>;

  requestPort(
    options?: {
      filters?: Array<{
        usbVendorId: number;
        usbProductId?: number;
      }>;
    }
  ): Promise<TotemSerialPort>;
}

function getSerialAPI(): TotemSerialAPI | null {
  const browser = navigator as Navigator & {
    serial?: TotemSerialAPI;
  };

  return browser.serial ?? null;
}

/* --------------------------------------------------
   Saved port information
-------------------------------------------------- */

const STORAGE_KEY = "totem-last-working-serial-port";

interface SavedPort {
  index: number;
  vendorId: number;
  productId: number;
}

let pendingPort: SavedPort | null = null;

function savePort(port: SavedPort): void {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify(port)
    );
  } catch (error) {
    console.warn(
      "Unable to remember serial port:",
      error
    );
  }
}

function loadPort(): SavedPort | null {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);

    if (!saved) return null;

    const parsed: unknown = JSON.parse(saved);

    if (
      typeof parsed !== "object" ||
      parsed === null
    ) {
      return null;
    }

    const port = parsed as Partial<SavedPort>;

    if (
      typeof port.index !== "number" ||
      !Number.isInteger(port.index) ||
      port.index < 0 ||
      typeof port.vendorId !== "number" ||
      typeof port.productId !== "number"
    ) {
      return null;
    }

    return {
      index: port.index,
      vendorId: port.vendorId,
      productId: port.productId,
    };
  } catch {
    return null;
  }
}

/* --------------------------------------------------
   Port identification
-------------------------------------------------- */

function getPortIdentity(
  port: TotemSerialPort
): {
  vendorId: number;
  productId: number;
} {
  const info = port.getInfo();

  return {
    vendorId: info.usbVendorId ?? 0,
    productId: info.usbProductId ?? 0,
  };
}

function matchesSavedPort(
  port: TotemSerialPort,
  saved: SavedPort
): boolean {
  const identity = getPortIdentity(port);

  return (
    identity.vendorId === saved.vendorId &&
    identity.productId === saved.productId
  );
}

/* --------------------------------------------------
   Create ZMK serial transport
-------------------------------------------------- */

type SerialTransport =
  Awaited<ReturnType<typeof serial_connect>>;

async function createTransport(
  port: TotemSerialPort
): Promise<SerialTransport> {
  const abortController = new AbortController();

  try {
    await port.open({
      baudRate: 12500,
    });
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

  const readable = port.readable;
  const writable = port.writable;

  if (!readable || !writable) {
    try {
      await port.close();
    } catch {
      // Ignore cleanup errors.
    }

    throw new Error(
      "The serial port does not provide the required streams."
    );
  }

  abortController.signal.addEventListener(
    "abort",
    () => {
      void (async () => {
        try {
          await readable.cancel();
        } catch {
          // Stream may be locked or closed.
        }

        try {
          await writable.close();
        } catch {
          // Stream may be locked or closed.
        }

        try {
          await port.close();
        } catch {
          // Port may already be closed.
        }
      })();
    },
    { once: true }
  );

  return {
    label,
    abortController,
    readable,
    writable,
  };
}

/* --------------------------------------------------
   Manual connection
-------------------------------------------------- */

async function connectManually(): Promise<SerialTransport> {
  const serial = getSerialAPI();

  if (!serial) {
    throw new Error(
      "Web Serial is unavailable. Use Chrome or Edge."
    );
  }

  const selectedPort = await serial.requestPort({});

  const ports = await serial.getPorts();

  const index = ports.indexOf(selectedPort);

  const identity = getPortIdentity(selectedPort);

  pendingPort =
    index >= 0
      ? {
          index,
          vendorId: identity.vendorId,
          productId: identity.productId,
        }
      : null;

  try {
    return await createTransport(selectedPort);
  } catch (error) {
    pendingPort = null;
    throw error;
  }
}

/* --------------------------------------------------
   Automatic connection
-------------------------------------------------- */

async function connectAutomatically(
  saved: SavedPort
): Promise<SerialTransport> {
  const serial = getSerialAPI();

  if (!serial) {
    throw new Error(
      "Web Serial is unavailable."
    );
  }

  const ports = await serial.getPorts();

  if (ports.length === 0) {
    throw new Error(
      "No authorized serial ports are available."
    );
  }

  const selectedPort = ports[saved.index];

  if (!selectedPort) {
    throw new Error(
      "The previously selected serial port is unavailable."
    );
  }

  if (!matchesSavedPort(selectedPort, saved)) {
    throw new Error(
      "The saved USB device no longer matches. " +
      "Please connect manually."
    );
  }

  return createTransport(selectedPort);
}

/* --------------------------------------------------
   Connected screen
-------------------------------------------------- */

function ConnectedScreen({
  disconnect,
  deviceName,
}: {
  disconnect: () => void | Promise<unknown>;
  deviceName: string;
}) {
  useEffect(() => {
    if (pendingPort) {
      savePort(pendingPort);
      pendingPort = null;
    }
  }, []);

  return (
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
            onClick={() => {
              void disconnect();
            }}
          >
            Disconnect
          </button>
        </div>
      </section>

      <BatteryHistorySection />
    </>
  );
}

/* --------------------------------------------------
   Disconnected screen
-------------------------------------------------- */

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

  const connectRef = useRef(connect);

  connectRef.current = connect;

  const [autoStatus, setAutoStatus] = useState(
    "Checking for your Totem dongle..."
  );

  useEffect(() => {
    if (attemptedRef.current) return;

    attemptedRef.current = true;

    let cancelled = false;

    async function attemptReconnect() {
      const serial = getSerialAPI();

      if (!serial) {
        setAutoStatus(
          "Automatic USB connection is not supported by this browser."
        );

        return;
      }

      const saved = loadPort();

      if (!saved) {
        setAutoStatus(
          "Connect manually once to remember your Totem dongle."
        );

        return;
      }

      try {
        const ports = await serial.getPorts();

        if (cancelled) return;

        if (ports.length === 0) {
          setAutoStatus(
            "No authorized serial ports found. Connect manually."
          );

          return;
        }

        if (
          !ports[saved.index] ||
          !matchesSavedPort(ports[saved.index], saved)
        ) {
          setAutoStatus(
            "Saved USB port unavailable. Connect manually."
          );

          return;
        }

        setAutoStatus(
          "Reconnecting to your saved Totem dongle..."
        );

        const transport = () =>
          connectAutomatically(saved);

        await connectRef.current(transport);

        if (!cancelled) {
          setAutoStatus("");
        }
      } catch (connectionError) {
        console.error(
          "Automatic connection failed:",
          connectionError
        );

        if (!cancelled) {
          setAutoStatus(
            "Automatic connection failed. Please connect manually."
          );
        }
      }
    }

    void attemptReconnect();

    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <section className="card connect-card">
      <div className="connect-content">

        <div className="connect-icon">
          ⌨️
        </div>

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
            <p>
              🚨 {String(error)}
            </p>
          </div>
        )}

        {!isLoading && (
          <button
            type="button"
            className="btn btn-primary btn-large"
            onClick={() => {
              pendingPort = null;
              void connect(connectManually);
            }}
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

/* --------------------------------------------------
   Main application
-------------------------------------------------- */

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
          <ConnectedScreen
            disconnect={disconnect}
            deviceName={deviceName}
          />
        )}
      />

      <footer className="app-footer">

        <p>
          <strong>
            ZMK Battery History Module
          </strong>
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
