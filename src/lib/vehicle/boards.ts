import {invoke} from "@tauri-apps/api/core";
import {requireBackend} from "./connection.ts";

/** One per `$APPDATA/<uid>/`, plugged in or not. Matched against `ScannedLink.candidateUid`. */
export interface KnownBoard {
    uid: string;
    displayName: string | null;
    autoConnect: boolean;
}

export function listKnownBoards(): Promise<KnownBoard[]> {
    requireBackend();
    return invoke<KnownBoard[]>("list_known_boards");
}

interface BoardProfile {
    displayName: string | null;
    autoConnect: boolean;
}

function getBoardProfile(uid: string): Promise<BoardProfile> {
    requireBackend();
    return invoke<BoardProfile>("get_board_profile", {uid});
}

function setBoardProfile(uid: string, profile: BoardProfile): Promise<void> {
    requireBackend();
    return invoke<void>("set_board_profile", {uid, profile});
}

/** Only the fields in `patch` change. */
export async function updateBoardProfile(uid: string, patch: Partial<BoardProfile>): Promise<void> {
    const current = await getBoardProfile(uid);
    await setBoardProfile(uid, {...current, ...patch});
}
