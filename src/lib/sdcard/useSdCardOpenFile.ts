import {useCallback, useEffect, useRef, useState} from "react";
import * as monaco from "monaco-editor";
import {readSdcardFile, writeSdcardFile} from "./sdcardFiles.ts";

function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

export interface SdCardOpenFile {
    path: string | null;
    dirty: boolean;
    saving: boolean;
    error: string | null;
    select: (path: string) => void;
    save: () => Promise<void>;
    /** For a file deleted, renamed or moved out from under the editor. */
    forget: (path: string) => void;
}

/**
 * One model at a time, unlike `useOpenScripts`: re-reading a local file on each switch is
 * cheap.
 */
export function useSdCardOpenFile(editor: monaco.editor.IStandaloneCodeEditor | null, folder: string | null): SdCardOpenFile {
    const [path, setPath] = useState<string | null>(null);
    const [dirty, setDirty] = useState(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const pathRef = useRef<string | null>(null);
    pathRef.current = path;

    useEffect(() => {
        setPath(null);
        setDirty(false);
        setError(null);
        editor?.setValue("");
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [folder]);

    useEffect(() => {
        if (!editor) return;
        const subscription = editor.onDidChangeModelContent(() => {
            if (pathRef.current) setDirty(true);
        });
        return () => subscription.dispose();
    }, [editor]);

    const select = useCallback(
        (nextPath: string) => {
            if (!editor || !folder) return;
            setError(null);
            setPath(nextPath);
            setDirty(false);
            // `readSdcardFile` throws synchronously outside the desktop app, so `.catch()`
            // alone isn't enough.
            try {
                readSdcardFile(folder, nextPath)
                    .then((content) => editor.setValue(content))
                    .catch((err) => setError(message(err)));
            } catch (err) {
                setError(message(err));
            }
        },
        [editor, folder],
    );

    const save = useCallback(async () => {
        if (!editor || !folder || !pathRef.current) return;
        setSaving(true);
        setError(null);
        try {
            await writeSdcardFile(folder, pathRef.current, editor.getValue());
            setDirty(false);
        } catch (err) {
            setError(message(err));
        } finally {
            setSaving(false);
        }
    }, [editor, folder]);

    // A ref because the action is registered once per editor.
    const saveRef = useRef(save);
    saveRef.current = save;

    useEffect(() => {
        if (!editor) return;
        const action = editor.addAction({
            id: "aetherius.sdcard.save",
            label: "Save",
            keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS],
            contextMenuGroupId: "9_aetherius",
            contextMenuOrder: 1,
            run: () => {
                void saveRef.current();
            },
        });
        return () => action.dispose();
    }, [editor]);

    const forget = useCallback(
        (removedPath: string) => {
            if (pathRef.current !== removedPath) return;
            setPath(null);
            setDirty(false);
            editor?.setValue("");
        },
        [editor],
    );

    return {path, dirty, saving, error, select, save, forget};
}
