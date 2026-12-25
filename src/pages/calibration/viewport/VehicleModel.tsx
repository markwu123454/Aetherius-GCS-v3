import type {VehicleKind} from "@/lib/vehicle/vehicle.ts";
import PlaneModel, {PlaneRotationDeg} from "./PlaneModel.tsx";
import QuadModel from "./QuadModel.tsx";

export default function VehicleModel({kind, rotationDeg}: {kind: VehicleKind | null; rotationDeg: PlaneRotationDeg}) {
    return kind === "multirotor" ? <QuadModel rotationDeg={rotationDeg} /> : <PlaneModel rotationDeg={rotationDeg} />;
}
