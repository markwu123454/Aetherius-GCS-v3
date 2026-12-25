export interface Store<T> {
    subscribe: (listener: () => void) => () => void;
    getSnapshot: () => T;
    set: (value: T) => void;
    update: (updater: (current: T) => T) => void;
}

/**
 * For state that must keep running with no component mounted. Read it with
 * `useSyncExternalStore(store.subscribe, store.getSnapshot)`.
 */
export function createStore<T>(initial: T): Store<T> {
    let value = initial;
    const listeners = new Set<() => void>();

    function notify(): void {
        for (const listener of listeners) listener();
    }

    return {
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        getSnapshot() {
            return value;
        },
        set(next) {
            value = next;
            notify();
        },
        update(updater) {
            value = updater(value);
            notify();
        },
    };
}
