import {useEffect, useRef} from "react";
import {listen} from "@tauri-apps/api/event";

/**
 * The handler is held in a ref, so a new closure each render doesn't re-subscribe. Does nothing
 * outside Tauri.
 */
export function useTauriEvent<T>(event: string, handler: (payload: T) => void): void {
    const handlerRef = useRef(handler);
    handlerRef.current = handler;

    useEffect(() => {
        let disposed = false;
        let unlisten: (() => void) | undefined;

        listen<T>(event, (message) => handlerRef.current(message.payload))
            .then((stop) => (disposed ? stop() : (unlisten = stop)))
            .catch(() => {});

        return () => {
            disposed = true;
            unlisten?.();
        };
    }, [event]);
}
