import {useCallback, useRef} from "react";
import type {PointerEvent as ReactPointerEvent} from "react";
import {useFrame, useThree} from "@react-three/fiber";

const DEFAULT_CAMERA_DISTANCE = 6;
const CAMERA_HEIGHT = 2.2;
/** Radians per pixel; dragging across the viewport is about a half turn. */
const DRAG_SENSITIVITY = 0.012;

/**
 * Not `OrbitControls`, because `viewYaw` is shared across `<Canvas>` instances. The default
 * `distance` fits the compass coverage sphere.
 */
export function CameraRig({viewYaw, distance = DEFAULT_CAMERA_DISTANCE}: {viewYaw: number; distance?: number}) {
    const {camera} = useThree();
    useFrame(() => {
        camera.position.set(distance * Math.sin(viewYaw), CAMERA_HEIGHT, distance * Math.cos(viewYaw));
        camera.lookAt(0, 0, 0);
    });
    return null;
}

export function useOrbitDrag(viewYaw: number, onViewYawChange: (yaw: number) => void) {
    const dragRef = useRef<{startX: number; startYaw: number} | null>(null);

    const onPointerDown = useCallback(
        (event: ReactPointerEvent<HTMLDivElement>) => {
            event.currentTarget.setPointerCapture(event.pointerId);
            dragRef.current = {startX: event.clientX, startYaw: viewYaw};
        },
        [viewYaw],
    );

    const onPointerMove = useCallback(
        (event: ReactPointerEvent<HTMLDivElement>) => {
            const drag = dragRef.current;
            if (!drag) {
                return;
            }
            // Negated so the model follows the pointer.
            onViewYawChange(drag.startYaw - (event.clientX - drag.startX) * DRAG_SENSITIVITY);
        },
        [onViewYawChange],
    );

    const endDrag = useCallback(() => {
        dragRef.current = null;
    }, []);

    return {onPointerDown, onPointerMove, onPointerUp: endDrag, onPointerCancel: endDrag};
}
