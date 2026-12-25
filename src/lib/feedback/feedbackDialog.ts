import {useSyncExternalStore} from "react";
import {EMPTY_DRAFT, type FeedbackDraft, type FeedbackKind} from "./feedback.ts";

interface DialogState {
    /** `null` while closed. */
    kind: FeedbackKind | null;
    /** Kept until sent, so an accidental Escape doesn't lose what was typed. */
    draft: FeedbackDraft;
}

let state: DialogState = {kind: null, draft: EMPTY_DRAFT};
const listeners = new Set<() => void>();

function set(next: DialogState) {
    state = next;
    for (const listener of listeners) listener();
}

export function openFeedback(kind: FeedbackKind) {
    set({...state, kind});
}

export function closeFeedback() {
    set({...state, kind: null});
}

export function setFeedbackKind(kind: FeedbackKind) {
    set({...state, kind});
}

export function setFeedbackDraft(draft: FeedbackDraft) {
    set({...state, draft});
}

export function finishFeedback() {
    set({kind: null, draft: EMPTY_DRAFT});
}

export function useFeedbackDialog(): DialogState {
    return useSyncExternalStore(
        (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        () => state,
    );
}
