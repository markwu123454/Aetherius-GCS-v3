import JoystickInput from "./JoystickInput.tsx";

/**
 * Separate from `ManualPanel` and float-only (see `panels.ts`), so switching dock tabs can't
 * unmount a live override. The grid cell gives `JoystickInput` a definite size to scale into.
 */
export default function RcOverridePanel() {
    return (
        <div className="flex h-full min-h-0 w-full items-stretch justify-center-safe overflow-auto bg-background p-3">
            <div className="grid min-w-0 flex-1 grid-cols-1 grid-rows-1">
                <JoystickInput/>
            </div>
        </div>
    );
}
