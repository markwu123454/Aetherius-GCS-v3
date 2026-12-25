import {getCurrentWindow} from "@tauri-apps/api/window";
import {DisplayMode} from "./settings.ts";

/** Leaving fullscreen doesn't restore decorations, so set both explicitly. */
export async function applyDisplayMode(mode: DisplayMode): Promise<void> {
    const window = getCurrentWindow();

    if (mode === "fullscreen") {
        await window.setFullscreen(true);
        return;
    }

    await window.setFullscreen(false);
    await window.setDecorations(mode === "windowed");
}
