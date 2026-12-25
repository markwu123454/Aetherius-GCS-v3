import StickBall from "./StickBall.tsx";

interface Stick {
    x: number | null;
    y: number | null;
}

/**
 * Grid columns, not flex: flex would size each column from its caption, not its ball. Each slot
 * is a size container, so the ball is the largest square that fits.
 */
export default function StickPair({
    left,
    right,
    leftLabel,
    rightLabel,
}: {
    left: Stick;
    right: Stick;
    leftLabel: string;
    rightLabel: string;
}) {
    return (
        <div className="grid min-h-0 w-full flex-1 grid-cols-2 grid-rows-[minmax(0,1fr)_auto] gap-x-[6%] gap-y-1">
            {[left, right].map((stick, index) => (
                <div key={index} className="min-h-0 min-w-0 [container-type:size]">
                    {/* Pushed toward the center gap, so height-limited balls don't drift
                        apart. */}
                    <div className={`${index === 0 ? "ml-auto" : "mr-auto"} aspect-square w-[min(100cqw,100cqh)]`}>
                        <StickBall x={stick.x} y={stick.y}/>
                    </div>
                </div>
            ))}
            <span className="text-center text-micro text-text-helper">{leftLabel}</span>
            <span className="text-center text-micro text-text-helper">{rightLabel}</span>
        </div>
    );
}
