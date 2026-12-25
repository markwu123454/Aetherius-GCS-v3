import React from "react";
import ReactDOM from "react-dom/client";

async function start() {
    // Must be installed before `App`'s modules evaluate, since several subscribe on import;
    // hence the dynamic import.
    if (import.meta.env.DEV && new URLSearchParams(window.location.search).has("mock")) {
        await import("./dev/mockBackend.ts");
    }
    const {default: App} = await import("./App");
    ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
        <React.StrictMode>
            <App/>
        </React.StrictMode>,
    );
}

void start();
