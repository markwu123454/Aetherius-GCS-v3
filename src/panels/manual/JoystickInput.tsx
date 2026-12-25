import {type KeyboardEvent as ReactKeyboardEvent, useEffect, useMemo, useRef, useState} from "react";
import StickPair from "./StickPair.tsx";
import FitBox from "./FitBox.tsx";
import {useRcChannels} from "@/lib/calibration/useRcChannels.ts";
import {useLiveParams} from "@/lib/params/useLiveParams.ts";
import {RC_CHANNEL_UNUSED} from "@/lib/calibration/rcChannels.ts";
import {StickFunction} from "@/lib/calibration/useRadioCalibration.ts";
import {sendRcOverride} from "@/lib/vehicle/commands.ts";
import {useVehicle} from "@/lib/vehicle/useVehicle.ts";
import {useSettings} from "@/lib/settings/useSettings.ts";
import type {RcOverrideMatch} from "@/lib/settings/settings.ts";
import {
    axisFromRaw,
    type ChannelCalibration,
    LEFT_STICK,
    RIGHT_STICK,
    rawFromAxis,
    resolveChannelCalibration,
    resolveStick,
    reversedParamIsBool,
} from "@/lib/calibration/stickMapping.ts";

/** Natural sizes, only used to compute `RATIO`. */
const STICK_SIZE = 112;
const LABEL_LINE = 16;
const PADDING_AND_BORDER = 2 * (8 + 1);
const RATIO = (STICK_SIZE * 2 + 16 + PADDING_AND_BORDER) / (LABEL_LINE + 8 + STICK_SIZE + 4 + LABEL_LINE + 8 + LABEL_LINE + PADDING_AND_BORDER);

interface KeyMapping {
    axis: "x" | "y";
    sign: 1 | -1;
}

interface StickValue {
    x: number;
    y: number;
}

// WASD is the left stick and arrows the right, as on a Mode 2 transmitter. Each key is a -1/0/1
// push.
const LEFT_KEYS: Record<string, KeyMapping> = {
    w: {axis: "y", sign: 1},
    s: {axis: "y", sign: -1},
    a: {axis: "x", sign: -1},
    d: {axis: "x", sign: 1},
};
const RIGHT_KEYS: Record<string, KeyMapping> = {
    ArrowUp: {axis: "y", sign: 1},
    ArrowDown: {axis: "y", sign: -1},
    ArrowLeft: {axis: "x", sign: -1},
    ArrowRight: {axis: "x", sign: 1},
};

/** So Shift+W still counts as "w". */
function normalizeKey(key: string): string {
    return key.length === 1 ? key.toLowerCase() : key;
}

function isTypingTarget(target: EventTarget | null): boolean {
    return target instanceof HTMLElement && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
}

/** A full `-1..1` sweep takes about 0.8s. */
const RAMP_RATE = 2.5;
/** Well inside ArduPilot's ~1s override timeout (`RC_OVERRIDE_TIME`) without flooding the link. */
const SEND_INTERVAL_MS = 100;

function clamp(value: number): number {
    return Math.min(1, Math.max(-1, value));
}

/** Opposite keys cancel out. */
function axisRate(held: ReadonlySet<string>, keymap: Record<string, KeyMapping>, axis: "x" | "y"): number {
    let rate = 0;
    for (const key of held) {
        const mapping = keymap[key];
        if (mapping && mapping.axis === axis) {
            rate += mapping.sign;
        }
    }
    return rate * RAMP_RATE;
}

function axesFromSticks(left: StickValue, right: StickValue): Record<StickFunction, number> {
    return {
        [LEFT_STICK.vertical]: left.y,
        [LEFT_STICK.horizontal]: left.x,
        [RIGHT_STICK.vertical]: right.y,
        [RIGHT_STICK.horizontal]: right.x,
    } as Record<StickFunction, number>;
}

type Calibrations = Partial<Record<StickFunction, ChannelCalibration>>;

/**
 * All four must resolve to channels 1-8. A partial override would leave some on the transmitter
 * while the display claims full control.
 */
function fullyEngageable(cal: Calibrations): cal is Record<StickFunction, ChannelCalibration> {
    return (["roll", "pitch", "throttle", "yaw"] as StickFunction[]).every((fn) => {
        const c = cal[fn];
        // Unresolved calibrations are present as `null`.
        return c !== null && c !== undefined && c.channel >= 1 && c.channel <= 8;
    });
}

/** `RC_CHANNEL_UNUSED` is also the override message's "ignore this field". */
function overrideChannels(axes: Record<StickFunction, number>, cal: Record<StickFunction, ChannelCalibration>): number[] {
    const channels = new Array(8).fill(RC_CHANNEL_UNUSED);
    (["roll", "pitch", "throttle", "yaw"] as StickFunction[]).forEach((fn) => {
        channels[cal[fn].channel - 1] = rawFromAxis(fn, axes[fn], cal[fn]);
    });
    return channels;
}

/** MAVLink's "release this channel back to the RC radio", unlike `RC_CHANNEL_UNUSED`. */
const RELEASE_CHANNEL = 0;

/** Throttle lever all the way down. */
const THROTTLE_MIN = -1;

/**
 * Unfocused, the sticks mirror the real RC input. Focusing starts overriding immediately,
 * before any key is touched. Keys ramp like a friction lever; `r` centers all but throttle.
 *
 * Blur releases roll/pitch/yaw to the transmitter and sends throttle once more where it was, as
 * it has no center. Then nothing is sent, so ArduPilot drops the throttle override after
 * `RC_OVERRIDE_TIME`.
 */
function useManualControl(
    focused: boolean,
    calibrations: Calibrations,
    rawChannels: number[] | null,
    armed: boolean,
    match: RcOverrideMatch,
) {
    const [held, setHeld] = useState<ReadonlySet<string>>(new Set());
    const heldRef = useRef(held);
    heldRef.current = held;

    const [left, setLeft] = useState<StickValue>({x: 0, y: 0});
    const [right, setRight] = useState<StickValue>({x: 0, y: 0});
    const leftRef = useRef(left);
    leftRef.current = left;
    const rightRef = useRef(right);
    rightRef.current = right;

    const calibrationsRef = useRef(calibrations);
    calibrationsRef.current = calibrations;
    const rawChannelsRef = useRef(rawChannels);
    rawChannelsRef.current = rawChannels;
    const armedRef = useRef(armed);
    armedRef.current = armed;
    const matchRef = useRef(match);
    matchRef.current = match;

    // The session couldn't be seeded safely (see `seedSticks`), so it sends nothing. Refocusing
    // tries again.
    const [blocked, setBlocked] = useState(false);
    const blockedRef = useRef(blocked);
    blockedRef.current = blocked;

    // Whether this session ever sent an override; if not, blur must not send a release.
    const engagedRef = useRef(false);
    const lastSendRef = useRef(0);
    // RC_CHANNELS reports overridden values, and keeps the last one if there's no receiver, so
    // `seedSticks` needs this to tell our own echo from the transmitter. Kept across sessions.
    const lastCommandedRef = useRef<(number | null)[]>(new Array(8).fill(null));

    const transmit = (channels: number[]) => {
        channels.forEach((value, index) => {
            if (value !== RC_CHANNEL_UNUSED && value !== RELEASE_CHANNEL) {
                lastCommandedRef.current[index] = value;
            }
        });
        try {
            void sendRcOverride(channels).catch(() => {});
        } catch {
            // No Tauri backend (plain browser dev).
        }
    };

    const send = (l: StickValue, r: StickValue) => {
        const cal = calibrationsRef.current;
        if (blockedRef.current || !fullyEngageable(cal)) {
            return;
        }
        engagedRef.current = true;
        lastSendRef.current = performance.now();
        transmit(overrideChannels(axesFromSticks(l, r), cal));
    };

    // Null for no reading, a sentinel or, unless `allowEcho`, our own last command.
    const reading = (fn: StickFunction, allowEcho: boolean): number | null => {
        const cal = calibrationsRef.current[fn];
        if (!cal) {
            return null;
        }
        const raw = rawChannelsRef.current?.[cal.channel - 1];
        if (raw === undefined || raw === RC_CHANNEL_UNUSED || raw === RELEASE_CHANNEL) {
            return null;
        }
        if (!allowEcho && raw === lastCommandedRef.current[cal.channel - 1]) {
            return null;
        }
        return axisFromRaw(fn, raw, cal);
    };

    // Follows `rcOverrideMatch`; sticks not matched or without a trustworthy reading start
    // centered, throttle at minimum.
    //
    // While armed, throttle always starts where the vehicle is flying: RC_CHANNELS (echo
    // included), then our last command. With neither, returns null and the session doesn't
    // engage, since cutting or guessing throttle mid-air is unsafe.
    const seedSticks = (): {left: StickValue; right: StickValue} | null => {
        const match = matchRef.current;
        const stick = (fn: StickFunction) => (match === "all" ? reading(fn, false) ?? 0 : 0);

        let throttle: number | null;
        if (armedRef.current) {
            const cal = calibrationsRef.current.throttle;
            const commanded = cal ? lastCommandedRef.current[cal.channel - 1] : null;
            throttle = reading("throttle", true) ?? (cal && commanded != null ? axisFromRaw("throttle", commanded, cal) : null);
            if (throttle === null) {
                return null;
            }
        } else {
            throttle = match === "none" ? THROTTLE_MIN : reading("throttle", false) ?? THROTTLE_MIN;
        }

        return {
            left: {x: stick(LEFT_STICK.horizontal), y: throttle},
            right: {x: stick(RIGHT_STICK.horizontal), y: stick(RIGHT_STICK.vertical)},
        };
    };

    // Called from the focus event so the seed lands in the same render; an effect would show
    // the previous session's sticks for a frame.
    const beginSession = () => {
        const seed = seedSticks();
        setHeld(new Set());
        setBlocked(seed === null);
        if (seed) {
            setLeft(seed.left);
            setRight(seed.right);
        }
    };

    // Releases roll/pitch/yaw, leaves throttle latched at `l.y`, and ends the session.
    const release = (l: StickValue) => {
        const cal = calibrationsRef.current;
        if (!engagedRef.current || !fullyEngageable(cal)) {
            engagedRef.current = false;
            return;
        }
        const channels = new Array(8).fill(RC_CHANNEL_UNUSED);
        channels[cal.roll.channel - 1] = RELEASE_CHANNEL;
        channels[cal.pitch.channel - 1] = RELEASE_CHANNEL;
        channels[cal.yaw.channel - 1] = RELEASE_CHANNEL;
        channels[cal.throttle.channel - 1] = rawFromAxis("throttle", l.y, cal.throttle);
        engagedRef.current = false;
        transmit(channels);
    };

    // By now the refs hold `beginSession`'s seed.
    useEffect(() => {
        if (!focused) {
            setHeld(new Set());
            release(leftRef.current);
            return;
        }
        send(leftRef.current, rightRef.current);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [focused]);

    // Unmounting while focused never fires blur, so release here. `release` reads refs, so its
    // values are current.
    useEffect(() => {
        return () => release(leftRef.current);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
        if (!focused) {
            return;
        }

        const relevant = (key: string) => key in LEFT_KEYS || key in RIGHT_KEYS;

        // Functional updates only: two keydowns can arrive before a re-render, and the second
        // would clobber the first.
        const onKeyDown = (event: KeyboardEvent) => {
            if (isTypingTarget(event.target)) {
                return;
            }
            const key = normalizeKey(event.key);
            if (key === "r") {
                event.preventDefault();
                const nextLeft = {...leftRef.current, x: 0};
                const nextRight = {x: 0, y: 0};
                setLeft(nextLeft);
                setRight(nextRight);
                send(nextLeft, nextRight);
                return;
            }
            if (!relevant(key)) {
                return;
            }
            event.preventDefault();
            setHeld((prev) => (prev.has(key) ? prev : new Set(prev).add(key)));
        };
        const onKeyUp = (event: KeyboardEvent) => {
            const key = normalizeKey(event.key);
            if (!relevant(key)) {
                return;
            }
            setHeld((prev) => {
                if (!prev.has(key)) {
                    return prev;
                }
                const next = new Set(prev);
                next.delete(key);
                return next;
            });
        };
        const onBlur = () => setHeld(new Set());

        window.addEventListener("keydown", onKeyDown);
        window.addEventListener("keyup", onKeyUp);
        window.addEventListener("blur", onBlur);
        return () => {
            window.removeEventListener("keydown", onKeyDown);
            window.removeEventListener("keyup", onKeyUp);
            window.removeEventListener("blur", onBlur);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [focused]);

    // One loop for the component's lifetime; it's nearly free while idle.
    useEffect(() => {
        let frame: number;
        let lastTime: number | null = null;

        const tick = (time: number) => {
            frame = requestAnimationFrame(tick);
            if (lastTime === null) {
                lastTime = time;
                return;
            }
            const dt = (time - lastTime) / 1000;
            lastTime = time;

            const heldNow = heldRef.current;
            let nextLeft = leftRef.current;
            let nextRight = rightRef.current;

            if (heldNow.size > 0) {
                const lRateX = axisRate(heldNow, LEFT_KEYS, "x");
                const lRateY = axisRate(heldNow, LEFT_KEYS, "y");
                if (lRateX !== 0 || lRateY !== 0) {
                    nextLeft = {x: clamp(nextLeft.x + lRateX * dt), y: clamp(nextLeft.y + lRateY * dt)};
                    setLeft(nextLeft);
                }

                const rRateX = axisRate(heldNow, RIGHT_KEYS, "x");
                const rRateY = axisRate(heldNow, RIGHT_KEYS, "y");
                if (rRateX !== 0 || rRateY !== 0) {
                    nextRight = {x: clamp(nextRight.x + rRateX * dt), y: clamp(nextRight.y + rRateY * dt)};
                    setRight(nextRight);
                }
            }

            // Re-sent even when the sticks are still, or ArduPilot times out the override.
            // `engagedRef` stops it after release, so control isn't grabbed back.
            if (engagedRef.current && time - lastSendRef.current >= SEND_INTERVAL_MS) {
                send(nextLeft, nextRight);
            }
        };

        frame = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(frame);
    }, []);

    return {left, right, blocked, beginSession};
}

export default function JoystickInput() {
    const [focused, setFocused] = useState(false);
    const containerRef = useRef<HTMLDivElement>(null);

    const channels = useRcChannels();
    const {values: live} = useLiveParams();
    const boolScheme = useMemo(() => reversedParamIsBool(live), [live]);
    const mirrored = useMemo(
        () => ({
            left: resolveStick(LEFT_STICK, channels, live, boolScheme),
            right: resolveStick(RIGHT_STICK, channels, live, boolScheme),
        }),
        [channels, live, boolScheme],
    );
    const calibrations = useMemo<Calibrations>(
        () =>
            Object.fromEntries(
                (["roll", "pitch", "throttle", "yaw"] as StickFunction[]).map((fn) => [fn, resolveChannelCalibration(fn, live, boolScheme)]),
            ),
        [live, boolScheme],
    );

    const {armed} = useVehicle();
    const {rcOverrideMatch} = useSettings();
    const {
        left: controlledLeft,
        right: controlledRight,
        blocked,
        beginSession,
    } = useManualControl(focused, calibrations, channels, armed, rcOverrideMatch);
    // A blocked session keeps showing the live input.
    const commanding = focused && !blocked;
    const left = commanding ? controlledLeft : mirrored.left;
    const right = commanding ? controlledRight : mirrored.right;

    // Lets keyboard users release control.
    const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
        if (event.key === "Escape") {
            containerRef.current?.blur();
        }
    };

    const sending = commanding && fullyEngageable(calibrations);

    return (
        <FitBox
            ref={containerRef}
            ratio={RATIO}
            tabIndex={0}
            onFocus={() => {
                // Focus can fire while already focused, and re-seeding would yank the sticks.
                if (!focused) {
                    beginSession();
                    setFocused(true);
                }
            }}
            onBlur={() => setFocused(false)}
            onKeyDown={onKeyDown}
            className={`flex flex-col items-center gap-2 border p-2 ${focused ? "border-state-info bg-layer-hover-01" : "border-transparent"}`}
        >
            <span className={`text-label ${focused ? "text-state-info" : "text-text-helper"}`}>
                {focused
                    ? sending
                        ? "Sending — Esc or click away to release"
                        : blocked
                            ? "Armed with no throttle reading — not sending"
                            : "RC overriding — not connected, not sending"
                    : "Click to enable RC override"}
            </span>
            <StickPair left={left} right={right} leftLabel="W A S D" rightLabel="Arrow keys"/>
            <span className="text-micro text-text-helper">R resets roll/pitch/yaw</span>
        </FitBox>
    );
}
