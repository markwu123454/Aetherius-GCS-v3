import {useEffect, useRef} from "react";
import {MenuItem} from "./topmenu/AppMenu.tsx";

export interface ContextMenuPosition {
    x: number;
    y: number;
}

interface ContextMenuProps extends ContextMenuPosition {
    items: MenuItem[];
    onClose: () => void;
}

const MENU_WIDTH = 208;
const ITEM_HEIGHT = 32;

/** Clamped to the viewport, since the cursor can be at the window's edge. */
export default function ContextMenu({x, y, items, onClose}: ContextMenuProps) {
    const rootRef = useRef<HTMLUListElement>(null);

    useEffect(() => {
        // Not `click`: the right-click's own release would close the menu it opened.
        const onOutsidePointerDown = (event: PointerEvent) => {
            if (!rootRef.current?.contains(event.target as Node)) {
                onClose();
            }
        };
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") {
                onClose();
            }
        };
        window.addEventListener("pointerdown", onOutsidePointerDown);
        window.addEventListener("keydown", onKeyDown);
        return () => {
            window.removeEventListener("pointerdown", onOutsidePointerDown);
            window.removeEventListener("keydown", onKeyDown);
        };
    }, [onClose]);

    const left = Math.min(x, window.innerWidth - MENU_WIDTH - 8);
    const top = Math.min(y, window.innerHeight - items.length * ITEM_HEIGHT - 8);

    return (
        <ul
            ref={rootRef}
            style={{left, top, width: MENU_WIDTH}}
            className="fixed z-50 border border-border-subtle bg-layer-01 shadow-overlay"
        >
            {items.map((item) => (
                <li key={item.label} className={item.separatorBefore ? "mt-1 border-t border-border-subtle pt-1" : ""}>
                    <button
                        type="button"
                        disabled={item.disabled}
                        title={item.title}
                        onClick={() => {
                            item.action?.();
                            onClose();
                        }}
                        className="flex h-control-sm w-full items-center px-4 text-left text-label text-text-secondary hover:bg-layer-hover-01 hover:text-text-primary disabled:text-text-disabled"
                    >
                        {item.label}
                    </button>
                </li>
            ))}
        </ul>
    );
}
