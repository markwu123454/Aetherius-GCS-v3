import {useMemo} from "react";
import {useLoader} from "@react-three/fiber";
import {GLTFLoader} from "three/examples/jsm/loaders/GLTFLoader.js";
import * as THREE from "three";

const MODEL_URL = "/models/low_poly_plane/scene.gltf";

/**
 * The export rests nose-along-+Z, left wing at +X; the rotation math needs nose-along--Z, right
 * wing at +X. Without this, left and right are mirrored in the "Target" view, which could bake
 * a mirrored calibration into the vehicle.
 */
const MODEL_CORRECTION = new THREE.Euler(0, Math.PI, 0);

const MODEL_SCALE = 0.45;

export interface PlaneRotationDeg {
    roll: number;
    pitch: number;
    yaw?: number;
}

interface PlaneModelProps {
    rotationDeg: PlaneRotationDeg;
}

// Signs match `ATTITUDE` (positive roll = right wing down, pitch = nose up, yaw = clockwise
// from above) for a model resting nose-along--Z, right-wing-along-+X, belly-along--Y.
//
// "YXZ" is ArduPilot's 3-2-1 sequence in these axes; other orders only look right with a single
// non-zero angle.
export function bodyRotationEuler(rotationDeg: PlaneRotationDeg): THREE.Euler {
    return new THREE.Euler(
        THREE.MathUtils.degToRad(rotationDeg.pitch),
        THREE.MathUtils.degToRad(-(rotationDeg.yaw ?? 0)),
        THREE.MathUtils.degToRad(-rotationDeg.roll),
        "YXZ",
    );
}

/**
 * "Low Poly Plane" by scailman (https://sketchfab.com/scailman), licensed CC-BY-4.0; see
 * `public/models/low_poly_plane/license.txt`. Attribution is shown in the About page.
 */
export default function PlaneModel({rotationDeg}: PlaneModelProps) {
    const gltf = useLoader(GLTFLoader, MODEL_URL);
    // `useLoader` returns one shared scene, so two viewports would fight over its transform.
    const scene = useMemo(() => gltf.scene.clone(true), [gltf]);
    const rotation = useMemo(
        () => bodyRotationEuler(rotationDeg),
        [rotationDeg.roll, rotationDeg.pitch, rotationDeg.yaw],
    );

    return (
        <group rotation={rotation}>
            <group rotation={MODEL_CORRECTION} scale={MODEL_SCALE}>
                <primitive object={scene} />
            </group>
        </group>
    );
}
