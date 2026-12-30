import {useSyncExternalStore} from "react";
import {createStore} from "@/lib/store.ts";
import {Root, toScriptError} from "./scriptFiles.ts";

export interface OverwriteQuestion {
    root: Root;
    path: string;
    answer: (overwrite: boolean) => void;
}

const questions = createStore<OverwriteQuestion[]>([]);

export function askOverwrite(root: Root, path: string): Promise<boolean> {
    return new Promise((resolve) => {
        const question: OverwriteQuestion = {
            root,
            path,
            answer: (overwrite) => {
                questions.update((prev) => prev.filter((q) => q !== question));
                resolve(overwrite);
            },
        };
        questions.update((prev) => [...prev, question]);
    });
}

/**
 * Tries without overwriting first, so a file the list doesn't show still gets the question.
 * Returns whether it was written.
 */
export async function askIfExists(root: Root, path: string, write: (overwrite: boolean) => Promise<void>): Promise<boolean> {
    try {
        await write(false);
    } catch (cause) {
        if (toScriptError(cause).code !== "exists") throw cause;
        if (!(await askOverwrite(root, path))) return false;
        await write(true);
    }
    return true;
}

export function useOverwriteQuestion(): OverwriteQuestion | undefined {
    return useSyncExternalStore(questions.subscribe, questions.getSnapshot)[0];
}
