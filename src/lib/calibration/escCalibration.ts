import {useSyncExternalStore} from "react";
import {listen} from "@tauri-apps/api/event";
import {createStore} from "@/lib/store.ts";
import {refreshLiveParams} from "@/lib/params/useLiveParams.ts";
import type {ConnectionStatus} from "@/lib/vehicle/connection.ts";

/**
 * ArduCopter ESC calibration (`esc_calibration.cpp`) runs at the next boot from battery power:
 * - `auto` (`ESC_CALIBRATION = 3`): full throttle for 5 s, then zero until power-cycled. Some
 * ESCs move on to their settings menu before the drop.
 * - `stick` (`1`): passes the throttle stick to every ESC, so the operator times the drop.
 * Needs the stick high at boot.
 *
 * `2` isn't offered: it skips that check and drives the motors unarmed.
 *
 * The vehicle sends no MAVLink during calibration, so only the link dropping and returning can
 * be observed; the operator ticks the rest. A module store because the link loss unmounts the
 * page.
 */
export type EscMode = "auto" | "stick";

export const ESC_CALIBRATION_VALUE: Record<EscMode, number> = {auto: 3, stick: 1};

/** `null` when no calibration is pending. It may have been set by another session or GCS. */
export function escModeFromParam(value: number | undefined): EscMode | null {
    if (value === 3) return "auto";
    if (value === 1 || value === 2) return "stick";
    return null;
}

export type EscPhase =
    | "idle"
    | "powerOff"
    /** Stick mode only: throttle to full before the battery goes in. */
    | "stickHigh"
    | "battery"
    | "safety"
    | "tones"
    | "powerCycle"
    /** Back after the final power cycle; checking board and parameters. */
    | "finished"
    | "normalBoot";

export interface EscMessage {
    at: number;
    severity: number;
    text: string;
}

/** `pending` until a fresh AUTOPILOT_VERSION arrives; `unknown` when there's no UID to compare. */
export type BoardCheck = "pending" | "same" | "different" | "unknown";

export interface EscCalibrationState {
    phase: EscPhase;
    mode: EscMode;
    /** The safety switch is engaged at boot (`BRD_SAFETY_DEFLT` ≠ 0). */
    safetyStep: boolean;
    /** STATUSTEXT received since calibration was turned on. */
    messages: EscMessage[];
    boardBefore: string | null;
    boardCheck: BoardCheck;
    /** The parameter store was cleared after the final power-up, so its values are post-boot. */
    paramsFresh: boolean;
}

const IDLE: EscCalibrationState = {
    phase: "idle",
    mode: "auto",
    safetyStep: false,
    messages: [],
    boardBefore: null,
    boardCheck: "pending",
    paramsFresh: false,
};

/**
 * How long heartbeats must last to count as a normal boot; ArduPilot sends a few before it
 * reaches the calibration check.
 */
const NORMAL_BOOT_AFTER_MS = 8_000;

/** Past this, no AUTOPILOT_VERSION is coming. */
const BOARD_CHECK_TIMEOUT_MS = 10_000;

/**
 * The backend may miss a reboot if the vehicle was only seconds into its uptime before, so
 * request a parameter reload directly after this.
 */
const PARAMS_RELOAD_FALLBACK_MS = 6_000;

const MESSAGE_LIMIT = 100;

const store = createStore<EscCalibrationState>(IDLE);

let normalBootTimer: ReturnType<typeof setTimeout> | null = null;
let boardCheckTimer: ReturnType<typeof setTimeout> | null = null;
let paramsFallbackTimer: ReturnType<typeof setTimeout> | null = null;

/** The link closed outright, so reconnecting re-downloads the parameters on its own. */
let paramsClearedSinceBegin = false;

/** From the `vehicle` snapshot; the frontend vehicle state doesn't carry it. */
let currentBoardUid: string | null = null;

/** An AUTOPILOT_VERSION that arrived before the `connected` status. */
let earlyBoardUid: string | null | undefined;

function clearTimers(): void {
    if (normalBootTimer !== null) clearTimeout(normalBootTimer);
    if (boardCheckTimer !== null) clearTimeout(boardCheckTimer);
    if (paramsFallbackTimer !== null) clearTimeout(paramsFallbackTimer);
    normalBootTimer = null;
    boardCheckTimer = null;
    paramsFallbackTimer = null;
}

function setPhase(phase: EscPhase): void {
    store.update((state) => ({...state, phase}));
}

export function beginEscCalibration(mode: EscMode, safetyStep: boolean): void {
    clearTimers();
    earlyBoardUid = undefined;
    paramsClearedSinceBegin = false;
    store.set({...IDLE, phase: "powerOff", mode, safetyStep, boardBefore: currentBoardUid});
}

export function confirmEscStep(): void {
    const {phase, safetyStep} = store.getSnapshot();
    if (phase === "stickHigh") setPhase("battery");
    else if (phase === "battery") setPhase(safetyStep ? "safety" : "tones");
    else if (phase === "safety") setPhase("tones");
    else if (phase === "tones") {
        clearTimers();
        setPhase("powerCycle");
    }
}

function markParamsFresh(): void {
    if (paramsFallbackTimer !== null) clearTimeout(paramsFallbackTimer);
    paramsFallbackTimer = null;
    store.update((state) => (state.paramsFresh ? state : {...state, paramsFresh: true}));
}

export function resetEscCalibration(): void {
    clearTimers();
    store.set(IDLE);
}

/**
 * The vehicle should be silent in these steps; a steady link means it booted normally. Includes
 * `stickHigh` because the battery may already be in.
 */
function awaitingCalibrationBoot(phase: EscPhase): boolean {
    return phase === "stickHigh" || phase === "battery" || phase === "safety" || phase === "tones";
}

function onLinkStatus(status: ConnectionStatus): void {
    const {phase} = store.getSnapshot();
    const connected = status === "connected";

    // Same statuses `useLiveParams` clears its values on.
    if (phase !== "idle" && status !== "connected" && status !== "connecting" && status !== "losing") {
        paramsClearedSinceBegin = true;
    }

    if (phase === "powerOff" && !connected) {
        setPhase(store.getSnapshot().mode === "stick" ? "stickHigh" : "battery");
        return;
    }

    if (awaitingCalibrationBoot(phase)) {
        if (!connected) {
            if (normalBootTimer !== null) clearTimeout(normalBootTimer);
            normalBootTimer = null;
        } else if (normalBootTimer === null) {
            normalBootTimer = setTimeout(() => {
                normalBootTimer = null;
                if (awaitingCalibrationBoot(store.getSnapshot().phase)) {
                    setPhase("normalBoot");
                }
            }, NORMAL_BOOT_AFTER_MS);
        }
        return;
    }

    if (phase === "powerCycle" && connected) {
        store.update((state) => ({...state, phase: "finished", boardCheck: "pending"}));
        if (paramsClearedSinceBegin) {
            markParamsFresh();
        } else {
            paramsFallbackTimer = setTimeout(() => {
                paramsFallbackTimer = null;
                if (store.getSnapshot().phase !== "finished" || store.getSnapshot().paramsFresh) return;
                refreshLiveParams();
                markParamsFresh();
            }, PARAMS_RELOAD_FALLBACK_MS);
        }
        if (earlyBoardUid !== undefined) {
            onAutopilotVersion(earlyBoardUid);
            return;
        }
        boardCheckTimer = setTimeout(() => {
            boardCheckTimer = null;
            store.update((state) => (state.boardCheck === "pending" ? {...state, boardCheck: "unknown"} : state));
        }, BOARD_CHECK_TIMEOUT_MS);
    }
}

function onAutopilotVersion(boardUid: string | null): void {
    currentBoardUid = boardUid;
    const state = store.getSnapshot();
    if (state.phase === "powerCycle") earlyBoardUid = boardUid;
    if (state.phase !== "finished" || state.boardCheck !== "pending") return;
    if (boardCheckTimer !== null) clearTimeout(boardCheckTimer);
    boardCheckTimer = null;
    const boardCheck: BoardCheck =
        boardUid === null || state.boardBefore === null ? "unknown" : boardUid === state.boardBefore ? "same" : "different";
    store.update((current) => ({...current, boardCheck}));
}

listen<ConnectionStatus>("link-status", (event) => onLinkStatus(event.payload)).catch(() => {});

listen("vehicle-rebooted", () => {
    const {phase} = store.getSnapshot();
    if (phase !== "powerCycle" && phase !== "finished") return;
    // Deferred so `useLiveParams` clears the old values first, or the panel would briefly read
    // the pre-boot ESC_CALIBRATION.
    setTimeout(markParamsFresh, 0);
}).catch(() => {});

// The snapshot below keeps the previous board's UID until a fresh one arrives.
listen<{boardUid: string | null}>("autopilot-version", (event) => onAutopilotVersion(event.payload.boardUid)).catch(
    () => {},
);

listen<{boardUid?: string | null}>("vehicle", (event) => {
    // Seeds the UID of a board connected before this module loaded; never judges the
    // post-reconnect board.
    if (event.payload.boardUid != null && store.getSnapshot().phase !== "finished") {
        currentBoardUid = event.payload.boardUid;
    }
}).catch(() => {});

listen<{severity: number; text: string}>("statustext", (event) => {
    if (store.getSnapshot().phase === "idle") return;
    const message: EscMessage = {at: Date.now(), severity: event.payload.severity, text: event.payload.text};
    store.update((state) => ({...state, messages: [...state.messages, message].slice(-MESSAGE_LIMIT)}));
}).catch(() => {});

export function useEscCalibration(): EscCalibrationState {
    return useSyncExternalStore(store.subscribe, store.getSnapshot);
}

/** Keeps the guide on screen through the expected link drops. */
export function escCalibrationInProgress(state: EscCalibrationState): boolean {
    return state.phase !== "idle";
}
