import {useCallback, useEffect, useRef, useState} from "react";
import * as monaco from "monaco-editor";
import {readLocalFile, readVehicleFile, Root, writeLocalFile, writeVehicleFile} from "./scriptFiles.ts";
import {nodeKey} from "./useFileTree.ts";

interface OpenModel {
    model: monaco.editor.ITextModel;
    subscription: monaco.IDisposable;
}

function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

export interface OpenFile {
    root: Root;
    path: string;
}

export interface OpenScripts {
    selected: OpenFile | null;
    /** Unsaved edits, keyed by `nodeKey(root, path)`. */
    dirty: Set<string>;
    saving: boolean;
    error: string | null;
    select: (root: Root, path: string) => void;
    save: () => Promise<void>;
    /** For files deleted, renamed or moved out from under the editor. */
    forget: (root: Root, path: string) => void;
}

/**
 * One Monaco model per opened file, kept so switching preserves undo history and cursor
 * position.
 */
export function useOpenScripts(editor: monaco.editor.IStandaloneCodeEditor | null): OpenScripts {
    const modelsRef = useRef<Map<string, OpenModel>>(new Map());
    const [selected, setSelected] = useState<OpenFile | null>(null);
    const [dirty, setDirty] = useState<Set<string>>(new Set());
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    // Models are disposed on unmount, not on file switch.
    useEffect(() => {
        return () => {
            modelsRef.current.forEach(({model, subscription}) => {
                subscription.dispose();
                model.dispose();
            });
            modelsRef.current.clear();
        };
    }, []);

    const select = useCallback(
        (root: Root, path: string) => {
            if (!editor) return;
            setError(null);
            const key = nodeKey(root, path);
            let open = modelsRef.current.get(key);
            if (!open) {
                // A blank placeholder until the read resolves. The URI lets Monaco pick the
                // language from the extension.
                const model = monaco.editor.createModel("", undefined, monaco.Uri.parse(`inmemory://${root}/${path}`));
                const subscription = model.onDidChangeContent(() => {
                    setDirty((prev) => new Set(prev).add(key));
                });
                open = {model, subscription};
                modelsRef.current.set(key, open);

                const opened = open;
                const read = root === "local" ? readLocalFile(path) : readVehicleFile(path);
                read
                    .then((content) => {
                        // `forget` may have replaced this entry before the read landed.
                        if (modelsRef.current.get(key) !== opened) return;
                        opened.model.setValue(content);
                        setDirty((prev) => {
                            const next = new Set(prev);
                            next.delete(key);
                            return next;
                        });
                    })
                    .catch((err) => setError(message(err)));
            }
            editor.setModel(open.model);
            setSelected({root, path});
        },
        [editor],
    );

    const save = useCallback(async () => {
        if (!selected) return;
        const key = nodeKey(selected.root, selected.path);
        const open = modelsRef.current.get(key);
        if (!open) return;
        setSaving(true);
        setError(null);
        try {
            const content = open.model.getValue();
            if (selected.root === "local") await writeLocalFile(selected.path, content);
            else await writeVehicleFile(selected.path, content);
            setDirty((prev) => {
                const next = new Set(prev);
                next.delete(key);
                return next;
            });
        } catch (err) {
            setError(message(err));
        } finally {
            setSaving(false);
        }
    }, [selected]);

    // A ref because the action is registered once per editor.
    const saveRef = useRef(save);
    saveRef.current = save;

    useEffect(() => {
        if (!editor) return;
        // `addAction` also puts "Save" in Monaco's right-click menu; there's no toolbar button.
        const action = editor.addAction({
            id: "aetherius.save",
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
        (root: Root, path: string) => {
            const key = nodeKey(root, path);
            const open = modelsRef.current.get(key);
            if (open) {
                open.subscription.dispose();
                open.model.dispose();
                modelsRef.current.delete(key);
            }
            setDirty((prev) => {
                if (!prev.has(key)) return prev;
                const next = new Set(prev);
                next.delete(key);
                return next;
            });
            if (selected && nodeKey(selected.root, selected.path) === key) {
                setSelected(null);
                editor?.setModel(null);
            }
        },
        [editor, selected],
    );

    return {selected, dirty, saving, error, select, save, forget};
}
