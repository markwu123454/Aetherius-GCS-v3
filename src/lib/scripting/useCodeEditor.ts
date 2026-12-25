import {RefObject, useEffect, useRef, useState} from "react";
import * as monaco from "monaco-editor";
import "./monacoWorkers.ts";
import {defineEditorTheme, EDITOR_THEME_NAME} from "./monacoTheme.ts";

// `defineTheme` is global, so once is enough.
let themeDefined = false;

export interface CodeEditor {
    containerRef: RefObject<HTMLDivElement | null>;
    /** `null` until Monaco has attached. */
    editor: monaco.editor.IStandaloneCodeEditor | null;
}

/**
 * One Monaco instance for the container's lifetime. Callers choose the file with
 * `editor.setModel`.
 */
export function useCodeEditor(): CodeEditor {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const [editor, setEditor] = useState<monaco.editor.IStandaloneCodeEditor | null>(null);

    useEffect(() => {
        if (!containerRef.current) return;

        if (!themeDefined) {
            defineEditorTheme();
            themeDefined = true;
        }

        const instance = monaco.editor.create(containerRef.current, {
            theme: EDITOR_THEME_NAME,
            fontFamily: "IBM Plex Mono",
            fontSize: 13,
            minimap: {enabled: false},
            automaticLayout: false,
        });

        const resizeObserver = new ResizeObserver(() => instance.layout());
        resizeObserver.observe(containerRef.current);

        setEditor(instance);

        return () => {
            resizeObserver.disconnect();
            instance.dispose();
            setEditor(null);
        };
    }, []);

    return {containerRef, editor};
}
