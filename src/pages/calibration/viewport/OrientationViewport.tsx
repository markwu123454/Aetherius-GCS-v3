import {Suspense} from "react";
import {Canvas} from "@react-three/fiber";
import type {VehicleKind} from "@/lib/vehicle/vehicle.ts";
import type {PlaneRotationDeg} from "./PlaneModel.tsx";
import VehicleModel from "./VehicleModel.tsx";
import {CameraRig, useOrbitDrag} from "./OrbitCamera.tsx";

interface OrientationViewportProps {
    label: string;
    vehicleKind: VehicleKind | null;
    rotationDeg: PlaneRotationDeg;
    /** Radians. Lifted to the parent so both viewports turn together. */
    viewYaw: number;
    onViewYawChange: (yaw: number) => void;
}

export default function OrientationViewport({label, vehicleKind, rotationDeg, viewYaw, onViewYawChange}: OrientationViewportProps) {
    const drag = useOrbitDrag(viewYaw, onViewYawChange);

    return (
        <div className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="text-micro text-text-helper uppercase">{label}</span>
            <div
                className="relative h-[420px] w-full touch-none border border-border-subtle bg-layer-01 [cursor:grab] active:[cursor:grabbing]"
                {...drag}
            >
                <Canvas dpr={[1, 2]} gl={{antialias: true}}>
                    <ambientLight intensity={0.7} />
                    <directionalLight position={[3, 5, 2]} intensity={1.2} />
                    <directionalLight position={[-3, -2, -4]} intensity={0.3} />
                    <CameraRig viewYaw={viewYaw} distance={2.5} />
                    <Suspense fallback={null}>
                        <VehicleModel kind={vehicleKind} rotationDeg={rotationDeg} />
                    </Suspense>
                </Canvas>
            </div>
        </div>
    );
}
