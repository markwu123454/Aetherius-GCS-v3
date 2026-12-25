import {useMemo} from "react";
import {useRcChannels} from "@/lib/calibration/useRcChannels.ts";
import {useLiveParams} from "@/lib/params/useLiveParams.ts";
import {LEFT_STICK, RIGHT_STICK, resolveStick, reversedParamIsBool} from "@/lib/calibration/stickMapping.ts";
import StickPair from "./StickPair.tsx";
import FitBox from "./FitBox.tsx";

/**
 * Natural sizes, only used to compute `RATIO`. Space for the warning line is always reserved,
 * since the ratio is fixed.
 */
const STICK_SIZE = 112;
const LABEL_LINE = 16;
const RATIO = (STICK_SIZE * 2 + 16) / (LABEL_LINE + 8 + STICK_SIZE + 4 + LABEL_LINE + 8 + LABEL_LINE);

/** The transmitter's actual stick positions. */
export default function JoystickDisplay() {
    const channels = useRcChannels();
    const {values: live} = useLiveParams();
    const boolScheme = useMemo(() => reversedParamIsBool(live), [live]);
    const left = useMemo(() => resolveStick(LEFT_STICK, channels, live, boolScheme), [channels, live, boolScheme]);
    const right = useMemo(() => resolveStick(RIGHT_STICK, channels, live, boolScheme), [channels, live, boolScheme]);

    return (
        <FitBox ratio={RATIO} className="flex flex-col items-center gap-2">
            <span className="text-label text-text-helper">RC Input</span>
            <StickPair left={left} right={right} leftLabel="Throttle / Yaw" rightLabel="Pitch / Roll"/>
            <span className={`text-micro ${channels ? "invisible" : "text-state-warn"}`}>RC not connected</span>
        </FitBox>
    );
}
