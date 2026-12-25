/**
 * Refreshes all bundled upstream data (except src-tauri/src/usb_boards.json, maintained by
 * hand).
 *
 * npm run update:data
 * npm run update:data -- --only=params,airspace
 * npm run update:data -- --skip=airspace
 * npm run update:data -- --cycle=2026-12-24 # airspace: a specific NASR cycle
 * npm run update:data -- --force # airspace: re-download and rebuild
 *
 * A failing step doesn't stop the others, but the run exits non-zero.
 */
import {spawnSync} from "node:child_process";
import {existsSync, readFileSync} from "node:fs";
import {join} from "node:path";
import {fileURLToPath} from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const script = (name) => join(ROOT, "scripts", name);

const args = process.argv.slice(2);
const listArg = (flag) => args.find((a) => a.startsWith(`${flag}=`))?.slice(flag.length + 1).split(",");
const only = listArg("--only");
const skip = listArg("--skip") ?? [];
const force = args.includes("--force");
const nasrArgs = args.filter((a) => a.startsWith("--cycle=") || a === "--force");

function run(name, extra = []) {
    const result = spawnSync(process.execPath, [script(name), ...extra], {cwd: ROOT, stdio: "inherit"});
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`${name} exited with ${result.status}`);
}

function airspaceUpToDate() {
    const cyclePath = join(ROOT, "data", "nasr", "CYCLE");
    const manifestPath = join(ROOT, "public", "airspace", "index.json");
    if (!existsSync(cyclePath) || !existsSync(manifestPath)) return false;
    const cycle = readFileSync(cyclePath, "utf-8").trim();
    const manifest = JSON.parse(readFileSync(manifestPath, "utf-8"));
    if (manifest.cycle !== cycle) return false;
    return Object.values(manifest.classes).every(({file}) => existsSync(join(ROOT, "public", "airspace", file)));
}

const STEPS = [
    {id: "params", run: () => run("build-params.mjs")},
    {id: "motor-layouts", run: () => run("build-motor-layouts.mjs")},
    {
        id: "airspace",
        run: () => {
            run("fetch-nasr.mjs", nasrArgs);
            if (!force && airspaceUpToDate()) return "already built for this cycle";
            run("build-airspace.mjs");
        },
    },
];

for (const id of [...(only ?? []), ...skip]) {
    if (!STEPS.some((step) => step.id === id)) {
        console.error(`unknown step "${id}" — steps are ${STEPS.map((s) => s.id).join(", ")}`);
        process.exit(1);
    }
}

const results = [];
for (const step of STEPS) {
    if ((only && !only.includes(step.id)) || skip.includes(step.id)) {
        results.push({id: step.id, status: "skipped"});
        continue;
    }
    console.log(`\n━━ ${step.id} ━━`);
    const started = Date.now();
    try {
        const note = step.run();
        results.push({id: step.id, status: "ok", note, seconds: (Date.now() - started) / 1000});
    } catch (error) {
        console.error(String(error?.message ?? error));
        results.push({id: step.id, status: "FAILED", seconds: (Date.now() - started) / 1000});
    }
}

console.log("\n━━ summary ━━");
for (const {id, status, note, seconds} of results) {
    const time = seconds === undefined ? "" : `${seconds.toFixed(1)}s`;
    console.log(`  ${id.padEnd(14)} ${status.padEnd(8)} ${time.padStart(7)}${note ? `  ${note}` : ""}`);
}

const changed = spawnSync("git", ["status", "--short", "--", "public/params", "public/airspace", "src/lib/frames"], {
    cwd: ROOT,
    encoding: "utf-8",
});
if (changed.status === 0) {
    console.log(changed.stdout.trim() ? `\nchanged:\n${changed.stdout.trimEnd()}` : "\nno committed data changed");
}

if (results.some((r) => r.status === "FAILED")) process.exit(1);
