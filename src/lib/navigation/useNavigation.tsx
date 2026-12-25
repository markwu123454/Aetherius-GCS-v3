import {createContext, ReactNode, useContext} from "react";
import {PageId} from "./navigation.ts";

export interface NavigationApi {
    /** Docks it at its remembered spot, or floats it. */
    openPanel: (id: string) => void;
    closePanel: (id: string) => void;
    openPage: (id: PageId) => void;
    closePage: () => void;
}

const NavigationContext = createContext<NavigationApi | null>(null);

export function NavigationProvider({value, children}: {value: NavigationApi; children: ReactNode}) {
    return <NavigationContext.Provider value={value}>{children}</NavigationContext.Provider>;
}

export function useNavigation(): NavigationApi {
    const value = useContext(NavigationContext);
    if (!value) {
        throw new Error("useNavigation() called outside a NavigationProvider");
    }
    return value;
}
