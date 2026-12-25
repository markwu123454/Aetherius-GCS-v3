import {useSyncExternalStore} from "react";
import {open as openDialog} from "@tauri-apps/plugin-dialog";
import {createStore} from "@/lib/store.ts";

const STORAGE_KEY = "aetherius.sdcard.folder";

function loadFolder(): string | null {
    try {
        return window.localStorage.getItem(STORAGE_KEY);
    } catch {
        return null;
    }
}

function saveFolder(path: string | null): void {
    try {
        if (path) {
            window.localStorage.setItem(STORAGE_KEY, path);
        } else {
            window.localStorage.removeItem(STORAGE_KEY);
        }
    } catch {
        // Worst case, the user re-picks the folder.
    }
}

// A module store, so the menu and all SD Card pages agree on the folder.
const folderStore = createStore<string | null>(loadFolder());

/** Cancelling keeps the current folder. */
async function chooseFolder(): Promise<void> {
    const path = await openDialog({directory: true, multiple: false});
    if (!path || Array.isArray(path)) return;
    folderStore.set(path);
    saveFolder(path);
}

function clearFolder(): void {
    folderStore.set(null);
    saveFolder(null);
}

export interface SdCard {
    /** Absolute; persisted across launches. */
    folder: string | null;
    chooseFolder: () => void;
    clearFolder: () => void;
}

export function useSdCard(): SdCard {
    const folder = useSyncExternalStore(folderStore.subscribe, folderStore.getSnapshot);
    return {folder, chooseFolder: () => void chooseFolder(), clearFolder};
}
