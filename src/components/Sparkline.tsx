import {Tone, TONE_TEXT} from "@/components/topmenu/StatusChip.tsx";

type SparklineProps = {
    values: number[];
    /**
     * Parallel to `values`: the tone at each sample, so the trace shows when a threshold was
     * crossed.
     */
    tones: Tone[];
    /** Draws `ok` and `neutral` in gray so only warn/danger stands out. */
    quiet?: boolean;
    /** Sizing only; color comes from `tones`. */
    className?: string;
} & (
    | {
          /**
           * Scales to the data's extent. `minRange` is the smallest visible span, so noise on a
           * flat signal isn't blown up.
           */
          autoScale: true;
          minRange?: number;
          min?: never;
          max?: never;
      }
    | {
          /**
           * For values whose absolute position matters, e.g. battery voltage on a 13–17.5 V
           * scale.
           */
          autoScale?: false;
          min: number;
          max: number;
          minRange?: never;
      }
);

/**
 * One `<line>` per pair of samples, so each segment can be colored by the sample it arrives at.
 *
 * The viewBox is fixed rather than measured: a ResizeObserver lags the layout by a render,
 * which flickers while a dock is resized. `vector-effect="non-scaling-stroke"` keeps the
 * stretched strokes even.
 */
export default function Sparkline(props: SparklineProps) {
    const {values, tones, quiet, className} = props;

    let lo: number, hi: number;
    if (props.autoScale) {
        if (values.length === 0) {
            lo = 0; hi = 1;
        } else {
            lo = values[0]; hi = values[0];
            for (const v of values) {
                if (v < lo) lo = v;
                if (v > hi) hi = v;
            }
            const floor = props.minRange ?? 0;
            if (hi - lo < floor) {
                const mid = (lo + hi) / 2;
                lo = mid - floor / 2;
                hi = mid + floor / 2;
            }
            // Keeps the line off the SVG edge.
            const pad = (hi - lo || 1) * 0.08;
            lo -= pad;
            hi += pad;
        }
    } else {
        lo = props.min;
        hi = props.max;
    }

    const span = hi - lo || 1;

    const points =
        values.length < 2
            ? []
            : values.map((value, index) => {
                  const x = (index / (values.length - 1)) * 100;
                  const clamped = Math.min(hi, Math.max(lo, value));
                  const y = 100 - ((clamped - lo) / span) * 100;
                  return {x, y};
              });

    return (
        // Values at either end of the range sit on the viewBox edge, where clipping would dim
        // half the stroke.
        <svg
            className={`${className ?? ""} overflow-visible`}
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            aria-hidden="true"
        >
            {points.slice(1).map((point, index) => {
                const prev = points[index];
                const tone = tones[index + 1] ?? "neutral";
                return (
                    <line
                        key={index}
                        x1={prev.x}
                        y1={prev.y}
                        x2={point.x}
                        y2={point.y}
                        className={quiet && (tone === "ok" || tone === "neutral") ? "text-text-helper" : TONE_TEXT[tone]}
                        stroke="currentColor"
                        strokeWidth={1.5}
                        strokeLinecap="round"
                        vectorEffect="non-scaling-stroke"
                        // `auto` lets the browser skip antialiasing.
                        shapeRendering="geometricPrecision"
                    />
                );
            })}
        </svg>
    );
}
