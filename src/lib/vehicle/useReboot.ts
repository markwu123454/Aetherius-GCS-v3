import {useCallback, useState} from "react";
import {rebootVehicle} from "./connection.ts";

function message(error: unknown): string {
    if (error instanceof Error) return error.message;
    return typeof error === "string" ? error : "Reboot failed";
}

export function useReboot() {
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const reboot = useCallback(async (force = false) => {
        setPending(true);
        setError(null);
        try {
            await rebootVehicle(force);
        } catch (cause) {
            setError(message(cause));
        } finally {
            setPending(false);
        }
    }, []);

    return {reboot, pending, error};
}
