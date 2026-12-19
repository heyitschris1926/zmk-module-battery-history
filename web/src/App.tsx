/**
 * ZMK Battery History Module
 *
 * Totem Battery Monitor with automatic USB reconnection.
 *
 * Preserves:
 * - Existing battery dashboard
 * - Battery history graphs
 * - Battery statistics
 * - Manual USB connection
 * - Existing ZMK Studio communication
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
 * Web Serial API type definitions.
 *
 * These declarations resolve the TypeScript errors:
 * - Cannot find name 'SerialPort'
 * - navigator.serial is of type unknown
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
 * Connect using a previously authorized USB serial port.
 *
 * Does not open the browser's device-selection dialog.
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
        "Unable to open the Totem USB
