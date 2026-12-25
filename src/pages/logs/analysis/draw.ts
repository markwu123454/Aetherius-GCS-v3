/** Plain canvas, for control over redraw cost at dataflash sample counts. */

/** Canvas styles don't understand `var(...)`. */
export function cssVar(el: Element, name: string, fallback: string): string {
    const value = getComputedStyle(el).getPropertyValue(name).trim();
    return value || fallback;
}

const ROW_COLOR_TOKENS = [
    "--color-blue-50",
    "--color-green-40",
    "--color-yellow-30",
    "--color-orange-40",
    "--color-red-40",
    "--color-blue-40",
    "--color-green-50",
    "--color-red-50",
];

export function rowColorToken(index: number): string {
    return ROW_COLOR_TOKENS[index % ROW_COLOR_TOKENS.length];
}

/** Must match `TimelineRow`'s label (`w-40`) and button (`w-8`) columns. */
export const ROW_LABEL_WIDTH_PX = 160;
export const ROW_BUTTON_COL_WIDTH_PX = 32;

export interface TimeScale {
    startUs: number;
    endUs: number;
    width: number;
}

export function toX(scale: TimeScale, timeUs: number): number {
    const span = Math.max(1, scale.endUs - scale.startUs);
    return ((timeUs - scale.startUs) / span) * scale.width;
}

/**
 * Autoscaled to the visible window. `NaN` (a record that didn't decode) breaks the line. Before
 * the first and after the last sample, a flat `neutral` line marks missing data.
 */
export function drawLine(
    ctx: CanvasRenderingContext2D,
    scale: TimeScale,
    height: number,
    times: number[],
    values: number[],
    color: string,
    neutral: string,
) {
    let min = Infinity;
    let max = -Infinity;
    let firstIdx = -1;
    let lastIdx = -1;
    for (let i = 0; i < values.length; i++) {
        if (Number.isNaN(values[i])) continue;
        if (values[i] < min) min = values[i];
        if (values[i] > max) max = values[i];
        if (firstIdx === -1) firstIdx = i;
        lastIdx = i;
    }
    if (firstIdx === -1) {
        return; // no valid sample anywhere in the visible window
    }
    if (min === max) {
        min -= 1;
        max += 1;
    }
    const pad = 4;
    const toY = (v: number) => height - pad - ((v - min) / (max - min)) * (height - pad * 2);

    if (times[firstIdx] > scale.startUs) {
        const y = toY(values[firstIdx]);
        ctx.strokeStyle = neutral;
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(toX(scale, times[firstIdx]), y);
        ctx.stroke();
    }

    ctx.strokeStyle = color;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    let drawing = false;
    for (let i = 0; i < times.length; i++) {
        const v = values[i];
        if (Number.isNaN(v)) {
            drawing = false;
            continue;
        }
        const x = toX(scale, times[i]);
        const y = toY(v);
        if (!drawing) {
            ctx.moveTo(x, y);
            drawing = true;
        } else {
            ctx.lineTo(x, y);
        }
    }
    ctx.stroke();

    if (times[lastIdx] < scale.endUs) {
        const y = toY(values[lastIdx]);
        ctx.strokeStyle = neutral;
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.moveTo(toX(scale, times[lastIdx]), y);
        ctx.lineTo(scale.width, y);
        ctx.stroke();
    }
}

/**
 * Held values as solid segments. Before the first record, after the last, and at `NaN` the
 * state is unknown, so it's drawn `neutral`.
 */
export function drawState(
    ctx: CanvasRenderingContext2D,
    scale: TimeScale,
    height: number,
    times: number[],
    values: number[],
    colorFor: (value: number) => string,
    neutral: string,
) {
    if (times.length === 0) {
        return;
    }
    if (times[0] > scale.startUs) {
        ctx.fillStyle = neutral;
        ctx.fillRect(0, 2, toX(scale, times[0]), height - 4);
    }
    for (let i = 0; i < times.length; i++) {
        const x0 = toX(scale, times[i]);
        const hasNext = i + 1 < times.length;
        const x1 = hasNext ? toX(scale, times[i + 1]) : scale.width;
        ctx.fillStyle = !hasNext || Number.isNaN(values[i]) ? neutral : colorFor(values[i]);
        ctx.fillRect(x0, 2, Math.max(1, x1 - x0), height - 4);
    }
}

export function drawPlayhead(ctx: CanvasRenderingContext2D, scale: TimeScale, height: number, playheadUs: number, color: string) {
    if (playheadUs < scale.startUs || playheadUs > scale.endUs) {
        return;
    }
    const x = toX(scale, playheadUs);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x + 0.5, 0);
    ctx.lineTo(x + 0.5, height);
    ctx.stroke();
}

/**
 * Scaled for HiDPI, so callers draw in CSS pixels. Called every redraw, which also handles
 * resizes.
 */
export function prepareCanvas(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const dpr = window.devicePixelRatio || 1;
    const targetW = Math.max(1, Math.round(width * dpr));
    const targetH = Math.max(1, Math.round(height * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) {
        return null;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    return ctx;
}
