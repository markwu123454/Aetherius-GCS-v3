import {useCallback, useState, useSyncExternalStore} from "react";
import {invoke} from "@tauri-apps/api/core";
import {listen} from "@tauri-apps/api/event";
import {ConnectionStatus, loadHistory, rebootVehicle, saveHistory, ScannedLink, withAttempt, withoutAttempt} from "./connection.ts";
import {KnownBoard, listKnownBoards, updateBoardProfile} from "./boards.ts";

export interface Connection {
    /** Typed into the connect field, not yet submitted. */
    draft: string;
    setDraft: (value: string) => void;
    /** Most recent first; deeper than what's shown. */
    history: string[];
    removeFromHistory: (endpoint: string) => void;
    available: ScannedLink[];
    /** Rescans now; the backend also scans every few seconds while disconnected. */
    scan: () => Promise<void>;
    status: ConnectionStatus;
    /** The address the transport was asked to open. */
    endpoint: string | null;
    error: string | null;
    /** Defaults to `draft`; pass `address` to reconnect without disturbing it. */
    connect: (address?: string) => Promise<void>;
    disconnect: () => Promise<void>;
    /**
     * A refusal or no answer lands in `error` and the link stays up. `force` is the armed
     * override.
     */
    reboot: (force?: boolean) => Promise<void>;
    knownBoards: KnownBoard[];
    /** Only the fields passed are changed. */
    saveBoard: (uid: string, patch: {displayName?: string | null; autoConnect?: boolean}) => Promise<void>;
}

function message(error: unknown): string {
    if (error instanceof Error) {
        return error.message;
    }
    return typeof error === "string" ? error : "Connection failed";
}

/** `LinkSnapshot` in link.rs. */
interface LinkSnapshot {
    status: ConnectionStatus;
    endpoint: string | null;
    error: string | null;
    available: ScannedLink[];
}

interface Shared {
    link: LinkSnapshot;
    /** An empty address or no backend; cleared by the next action. */
    localError: string | null;
    history: string[];
    knownBoards: KnownBoard[];
}

/* One store for the whole app, mirroring the backend's link manager. Per-component state would
   run duplicate scans and disagree on muted boards. */
let shared: Shared = {
    link: {status: "disconnected", endpoint: null, error: null, available: []},
    localError: null,
    history: loadHistory(),
    knownBoards: [],
};
const listeners = new Set<() => void>();
let started = false;

function update(patch: Partial<Shared>) {
    shared = {...shared, ...patch};
    for (const listener of listeners) listener();
}

async function refreshKnownBoards() {
    try {
        update({knownBoards: await listKnownBoards()});
    } catch {
        update({knownBoards: []});
    }
}

function applyLink(link: LinkSnapshot) {
    const patch: Partial<Shared> = {link};
    // Covers typed, picked and automatic connects alike.
    if (link.endpoint && link.endpoint !== shared.link.endpoint) {
        patch.history = withAttempt(shared.history, link.endpoint);
        saveHistory(patch.history);
    }
    // A first connect creates the board's profile directory.
    if (link.status === "connected" && shared.link.status !== "connected") {
        void refreshKnownBoards();
    }
    update(patch);
}

function start() {
    if (started) return;
    started = true;
    listen<LinkSnapshot>("link-state", (event) => applyLink(event.payload)).catch(() => {
        // No Tauri backend (plain browser dev): stays "disconnected".
    });
    // Catches up on anything before the first event.
    invoke<LinkSnapshot>("link_state").then(applyLink).catch(() => {});
    void refreshKnownBoards();
}

function subscribe(listener: () => void) {
    start();
    listeners.add(listener);
    return () => listeners.delete(listener);
}

function getSnapshot() {
    return shared;
}

async function connect(address: string) {
    const trimmed = address.trim();
    if (!trimmed) {
        update({localError: "Enter an address to connect to."});
        return;
    }
    update({localError: null});
    try {
        // Resolves when the attempt starts; the outcome arrives in the next snapshot.
        await invoke("connect_link", {endpoint: trimmed});
    } catch (cause) {
        update({localError: message(cause)});
    }
}

async function disconnect() {
    update({localError: null});
    try {
        await invoke("disconnect_link");
    } catch (cause) {
        update({localError: message(cause)});
    }
}

async function reboot(force = false) {
    update({localError: null});
    try {
        await rebootVehicle(force);
    } catch {
        // The reason is in the snapshot's `error`.
    }
}

async function scan() {
    try {
        await invoke("refresh_links");
    } catch {
        // No backend, or the scan failed: keep the snapshot.
    }
}

function removeFromHistory(address: string) {
    const history = withoutAttempt(shared.history, address);
    saveHistory(history);
    update({history});
}

async function saveBoard(uid: string, patch: {displayName?: string | null; autoConnect?: boolean}) {
    // The backend un-mutes the board when auto-connect is turned on.
    await updateBoardProfile(uid, patch);
    await refreshKnownBoards();
}

/** Decides nothing itself; scanning, auto-connect and muting happen in link.rs. */
export function useConnection(): Connection {
    const state = useSyncExternalStore(subscribe, getSnapshot);
    const [draft, setDraft] = useState<string>(() => shared.history[0] ?? "");

    const connectTo = useCallback((address?: string) => connect(address ?? draft), [draft]);

    return {
        draft,
        setDraft,
        history: state.history,
        removeFromHistory,
        available: state.link.available,
        scan,
        status: state.link.status,
        endpoint: state.link.endpoint,
        error: state.localError ?? state.link.error,
        connect: connectTo,
        disconnect,
        reboot,
        knownBoards: state.knownBoards,
        saveBoard,
    };
}
