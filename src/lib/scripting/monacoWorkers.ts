import EditorWorker from "monaco-editor/editor/editor.worker?worker";

/**
 * Lua has no worker of its own, so every request gets the base editor worker. Import before
 * creating an editor.
 */
self.MonacoEnvironment = {
    getWorker: () => new EditorWorker(),
};
