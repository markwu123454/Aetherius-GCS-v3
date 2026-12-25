import {ReactNode} from "react";

interface FullScreenPageProps {
    children: ReactNode;
}

/**
 * Covers the workspace rather than hiding or replacing it, so the map keeps its WebGL context
 * and never sees a 0×0 resize. `TopBar` renders the title and back control.
 */
export default function FullScreenPage({children}: FullScreenPageProps) {
    return <div className="absolute inset-0 z-10 overflow-auto bg-background">{children}</div>;
}
