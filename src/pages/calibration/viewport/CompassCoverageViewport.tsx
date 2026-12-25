import {Suspense, useEffect, useRef, useState} from "react";
import {Canvas} from "@react-three/fiber";
import * as THREE from "three";
import type {MagField} from "@/lib/calibration/useCompassCalibration.ts";
import type {VehicleKind} from "@/lib/vehicle/vehicle.ts";
import type {PlaneRotationDeg} from "./PlaneModel.tsx";
import VehicleModel from "./VehicleModel.tsx";
import CoverageSphere from "./CoverageSphere.tsx";
import {CameraRig, useOrbitDrag} from "./OrbitCamera.tsx";

const LEVEL_ROTATION: PlaneRotationDeg = {roll: 0, pitch: 0, yaw: 0};

interface CompassCoverageViewportProps {
    vehicleKind: VehicleKind | null;
    /** `null` until telemetry has arrived. */
    rotationDeg: PlaneRotationDeg | null;
    coveredMask: boolean[];
    /** Body frame. */
    field: MagField | null;
}

export default function CompassCoverageViewport({vehicleKind, rotationDeg, coveredMask, field}: CompassCoverageViewportProps) {
    const [viewYaw, setViewYaw] = useState(0);
    const drag = useOrbitDrag(viewYaw, setViewYaw);
    const rotation = rotationDeg ?? LEVEL_ROTATION;

    // Yaw is absolute, so start the camera behind the vehicle on the first real attitude rather
    // than facing north.
    const alignedRef = useRef(false);
    useEffect(() => {
        if (alignedRef.current || rotationDeg === null) return;
        alignedRef.current = true;
        setViewYaw(-THREE.MathUtils.degToRad(rotationDeg.yaw ?? 0));
    }, [rotationDeg]);

    return (
        <div
            className="relative h-[560px] w-full touch-none border border-border-subtle bg-layer-01 [cursor:grab] active:[cursor:grabbing]"
            {...drag}
        >
            <Canvas dpr={[1, 2]} gl={{antialias: true}}>
                <ambientLight intensity={0.7} />
                <directionalLight position={[3, 5, 2]} intensity={1.2} />
                <directionalLight position={[-3, -2, -4]} intensity={0.3} />
                <CameraRig viewYaw={viewYaw} />
                <Suspense fallback={null}>
                    <VehicleModel kind={vehicleKind} rotationDeg={rotation} />
                </Suspense>
                <CoverageSphere rotationDeg={rotation} coveredMask={coveredMask} field={field} />
            </Canvas>
        </div>
    );
}
