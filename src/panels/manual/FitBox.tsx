import {forwardRef, type ComponentPropsWithoutRef} from "react";

interface FitBoxProps extends ComponentPropsWithoutRef<"div"> {
    /** width / height */
    ratio: number;
}

/**
 * `object-fit: contain` for a box: `min(100cqw, ratio × 100cqh)` sizes it from the cell, never
 * from its content. The ref and props go on the inner box, which `JoystickInput` needs to be
 * focusable.
 */
const FitBox = forwardRef<HTMLDivElement, FitBoxProps>(function FitBox({ratio, className = "", style, ...rest}, ref) {
    return (
        <div className="flex h-full min-h-0 w-full min-w-0 items-center justify-center [container-type:size]">
            <div
                ref={ref}
                style={{aspectRatio: ratio, width: `min(100cqw, ${ratio} * 100cqh)`, ...style}}
                className={`min-h-0 min-w-0 ${className}`}
                {...rest}
            />
        </div>
    );
});

export default FitBox;
