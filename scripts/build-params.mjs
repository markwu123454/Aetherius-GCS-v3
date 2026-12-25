/**
 * Builds `public/params/<vehicle>.json` from ArduPilot's `apm.pdef.xml`.
 *
 * npm run build:params [-- --vehicle=ArduPlane]
 *
 * Labels are ArduPilot's, verbatim. The vehicle prefix is dropped, duplicate names (heli/multi
 * variants) keep the first occurrence, and a missing `user` level means "Standard".
 */
import {readFileSync, writeFileSync, mkdirSync, existsSync} from "node:fs";
import {join} from "node:path";
import {fileURLToPath} from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const OUT_DIR = join(ROOT, "public", "params");
const VEHICLES = ["ArduCopter", "ArduPlane"];
const sourceUrl = (vehicle) => `https://autotest.ardupilot.org/Parameters/${vehicle}/apm.pdef.xml`;

const args = process.argv.slice(2);
const vehicleFilter = args
    .find((a) => a.startsWith("--vehicle="))
    ?.slice("--vehicle=".length)
    .split(",");

const vehicles = vehicleFilter ?? VEHICLES;
for (const vehicle of vehicles) {
    if (!VEHICLES.includes(vehicle)) {
        console.error(`unknown vehicle "${vehicle}" — expected one of ${VEHICLES.join(", ")}`);
        process.exit(1);
    }
}

function unescapeXml(text) {
    return text
        .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
        .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&amp;/g, "&");
}

function attributes(tag) {
    const out = {};
    for (const [, key, value] of tag.matchAll(/([A-Za-z_][\w.-]*)="([^"]*)"/g)) out[key] = unescapeXml(value);
    return out;
}

function options(body, tag) {
    const pattern = new RegExp(`<${tag} code="([^"]*)">([^<]*)</${tag}>`, "g");
    return [...body.matchAll(pattern)].map(([, code, label]) => ({value: Number(code), label: unescapeXml(label)}));
}

/** Key order is fixed so output diffs cleanly. */
function parseParam(head, body) {
    const attrs = attributes(head);
    const fields = {};
    for (const [, key, value] of body.matchAll(/<field name="([^"]*)">([^<]*)<\/field>/g)) {
        fields[key] = unescapeXml(value).trim();
    }

    const param = {
        name: attrs.name.includes(":") ? attrs.name.slice(attrs.name.indexOf(":") + 1) : attrs.name,
        humanName: attrs.humanName ?? "",
        description: attrs.documentation ?? "",
        user: attrs.user ?? "Standard",
    };

    if (fields.Units !== undefined) param.units = fields.Units;
    if (fields.UnitText !== undefined) param.unitText = fields.UnitText;

    if (fields.Range !== undefined) {
        const range = fields.Range.split(/\s+/).map(Number);
        if (range.length === 2 && range.every(Number.isFinite)) param.range = range;
    }
    if (fields.Increment !== undefined && Number.isFinite(Number(fields.Increment))) {
        param.increment = Number(fields.Increment);
    }

    const values = options(body, "value");
    if (values.length > 0) param.values = values;
    const bitmask = options(body, "bit");
    if (bitmask.length > 0) param.bitmask = bitmask;

    if (fields.ReadOnly === "True") param.readOnly = true;
    if (fields.RebootRequired === "True") param.rebootRequired = true;
    if (fields.Volatile === "True") param.volatile = true;
    if (fields.Calibration === "1" || attrs.calibration === "1") param.calibration = true;

    return param;
}

function parsePdef(xml) {
    const groups = [];
    const seen = new Set();
    let parsed = 0;
    let duplicates = 0;

    for (const [, groupName, groupBody] of xml.matchAll(/<parameters name="([^"]*)">([\s\S]*?)<\/parameters>/g)) {
        const params = [];
        for (const [, head, body] of groupBody.matchAll(/<param ([^>]*)>([\s\S]*?)<\/param>/g)) {
            parsed++;
            const param = parseParam(head, body);
            if (seen.has(param.name)) {
                duplicates++;
                continue;
            }
            seen.add(param.name);
            params.push(param);
        }
        if (params.length > 0) groups.push({key: unescapeXml(groupName), params});
    }

    // The regex relies on param_parse.py's regular output; better no update than a silently
    // short sheet.
    const declared = (xml.match(/<param /g) ?? []).length;
    if (declared === 0 || parsed !== declared) {
        throw new Error(`parsed ${parsed} of ${declared} <param> elements — pdef format changed?`);
    }

    return {groups, parsed, duplicates};
}

function previousNames(path) {
    if (!existsSync(path)) return null;
    try {
        const sheet = JSON.parse(readFileSync(path, "utf-8"));
        return {fetchedAt: sheet.fetchedAt, names: new Set(sheet.groups.flatMap((g) => g.params.map((p) => p.name)))};
    } catch {
        return null;
    }
}

/** Windows reports a file briefly locked by an indexer or antivirus as EBUSY/EPERM/UNKNOWN. */
async function writeWithRetry(path, data, attempts = 5) {
    for (let attempt = 1; ; attempt++) {
        try {
            writeFileSync(path, data);
            return;
        } catch (error) {
            if (attempt >= attempts || !["EBUSY", "EPERM", "UNKNOWN"].includes(error.code)) throw error;
            await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
        }
    }
}

function listNames(names, max = 24) {
    return names.length <= max ? names.join(" ") : `${names.slice(0, max).join(" ")} … +${names.length - max} more`;
}

async function buildVehicle(vehicle) {
    const url = sourceUrl(vehicle);
    const response = await fetch(url, {headers: {"User-Agent": "aetherius-gcs data update"}});
    if (!response.ok) throw new Error(`could not fetch ${url} (${response.status})`);
    const xml = await response.text();

    const {groups, parsed, duplicates} = parsePdef(xml);
    // Local date: UTC would stamp evening runs in the Americas as tomorrow.
    const sheet = {vehicle, source: url, fetchedAt: new Date().toLocaleDateString("en-CA"), groups};

    const outPath = join(OUT_DIR, `${vehicle}.json`);
    const before = previousNames(outPath);

    mkdirSync(OUT_DIR, {recursive: true});
    await writeWithRetry(outPath, JSON.stringify(sheet));

    const names = groups.flatMap((g) => g.params.map((p) => p.name));
    console.log(
        `${vehicle}: ${names.length} params in ${groups.length} groups ` +
        `(${parsed} in pdef, ${duplicates} duplicate names dropped) → public/params/${vehicle}.json`,
    );

    if (before) {
        const added = names.filter((n) => !before.names.has(n));
        const nameSet = new Set(names);
        const removed = [...before.names].filter((n) => !nameSet.has(n));
        console.log(`  since ${before.fetchedAt}: +${added.length} -${removed.length}`);
        if (added.length > 0) console.log(`  added:   ${listNames(added)}`);
        if (removed.length > 0) console.log(`  removed: ${listNames(removed)}`);
    }
}

for (const vehicle of vehicles) await buildVehicle(vehicle);
