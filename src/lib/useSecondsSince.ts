import {useEffect, useState} from "react";

/**
 * Unlike `useNow`, the clock restarts when `since` changes, so the age is never negative and
 * turns over on time.
 */
export function useSecondsSince(since: number | null): number | null {
    const [now, setNow] = useState(() => Date.now());
    const [anchor, setAnchor] = useState(since);

    // During render, so no frame measures the new `since` against the old clock.
    if (since !== anchor) {
        setAnchor(since);
        setNow(Date.now());
    }

    useEffect(() => {
        if (since === null) {
            return;
        }
        let timer: number;
        const schedule = () => {
            const untilNextSecond = 1_000 - ((Date.now() - since) % 1_000);
            timer = window.setTimeout(() => {
                setNow(Date.now());
                schedule();
            }, untilNextSecond);
        };
        schedule();
        return () => window.clearTimeout(timer);
    }, [since]);

    return since === null ? null : Math.floor((now - since) / 1_000);
}
