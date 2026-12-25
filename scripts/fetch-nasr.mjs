/**
 * Downloads the FAA's Class B/C/D/E shapefiles into `data/nasr/` for `npm run build:airspace`.
 *
 * npm run fetch:nasr [-- --cycle=2026-12-24] [-- --force]
 *
 * The CSV zip is only needed for its cycle date. A failed download leaves the previous cycle in
 * place.
 */
import {createReadStream, createWriteStream, existsSync, mkdirSync, openSync, readSync, closeSync, fstatSync,
    readFileSync, readdirSync, renameSync, rmSync, writeFileSync} from "node:fs";
import {dirname, join, normalize, isAbsolute, sep} from "node:path";
import {Readable, Transform} from "node:stream";
import {pipeline} from "node:stream/promises";
import {fileURLToPath} from "node:url";
import {createInflateRaw, crc32} from "node:zlib";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const NASR_DIR = join(ROOT, "data", "nasr");
const DOWNLOAD_DIR = join(NASR_DIR, ".download");
const CYCLE_FILE = join(NASR_DIR, "CYCLE");
const KEEP = new Set(["README.md", ".download"]);

const BASE = "https://nfdc.faa.gov/webContent/28DaySub";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** AIRAC cycles run every 28 days; 2020-01-02 is cycle 2001. */
const AIRAC_EPOCH = Date.UTC(2020, 0, 2);
const CYCLE_MS = 28 * 86_400_000;

const args = process.argv.slice(2);
const force = args.includes("--force");
const cycleArg = args.find((a) => a.startsWith("--cycle="))?.slice("--cycle=".length);

/** Local calendar date as UTC midnight, so the cycle flips on the local effective date. */
function currentCycle(today = Date.parse(new Date().toLocaleDateString("en-CA"))) {
    const n = Math.floor((today - AIRAC_EPOCH) / CYCLE_MS);
    return new Date(AIRAC_EPOCH + n * CYCLE_MS).toISOString().slice(0, 10);
}

function sources(cycle) {
    const [year, month, day] = cycle.split("-");
    const csvStamp = `${day}_${MONTHS[Number(month) - 1]}_${year}`;
    return [
        {name: "class_airspace_shape_files.zip", url: `${BASE}/${cycle}/class_airspace_shape_files.zip`},
        {name: `${csvStamp}_CLS_ARSP_CSV.zip`, url: `${BASE}/extra/${csvStamp}_CLS_ARSP_CSV.zip`, only: ["CLS_ARSP.csv"]},
    ];
}

async function download(url, destination) {
    const response = await fetch(url, {headers: {"User-Agent": "Mozilla/5.0 (aetherius-gcs data update)"}});
    if (!response.ok || !response.body) throw new Error(`could not fetch ${url} (${response.status})`);
    const type = response.headers.get("content-type") ?? "";
    if (!type.includes("zip") && !type.includes("octet-stream")) {
        throw new Error(`${url} returned ${type || "no content type"}, not a zip — is the cycle published yet?`);
    }

    const total = Number(response.headers.get("content-length")) || 0;
    let received = 0;
    let lastReport = 0;
    const progress = new Transform({
        transform(chunk, _encoding, callback) {
            received += chunk.length;
            if (total > 0 && received - lastReport > total / 10) {
                lastReport = received;
                process.stdout.write(`  ${((received / total) * 100).toFixed(0)}%`);
            }
            callback(null, chunk);
        },
    });

    const part = `${destination}.part`;
    await pipeline(Readable.fromWeb(response.body), progress, createWriteStream(part));
    if (total > 0) process.stdout.write("\n");
    if (total > 0 && received !== total) throw new Error(`${url}: got ${received} of ${total} bytes`);
    renameSync(part, destination);
    return received;
}

/** Handles stored or deflated entries under 4GB; throws on anything else. */
function zipEntries(path) {
    const fd = openSync(path, "r");
    try {
        const size = fstatSync(fd).size;
        const tailLength = Math.min(size, 65_557);
        const tail = Buffer.alloc(tailLength);
        readSync(fd, tail, 0, tailLength, size - tailLength);

        const eocd = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
        if (eocd < 0) throw new Error(`${path} is not a zip file`);
        const count = tail.readUInt16LE(eocd + 10);
        const cdSize = tail.readUInt32LE(eocd + 12);
        const cdOffset = tail.readUInt32LE(eocd + 16);
        if (cdOffset === 0xffffffff || count === 0xffff) throw new Error(`${path} is zip64, which isn't supported`);

        const cd = Buffer.alloc(cdSize);
        readSync(fd, cd, 0, cdSize, cdOffset);

        const entries = [];
        let at = 0;
        for (let i = 0; i < count; i++) {
            if (cd.readUInt32LE(at) !== 0x02014b50) throw new Error(`${path}: bad central directory`);
            const method = cd.readUInt16LE(at + 10);
            const crc = cd.readUInt32LE(at + 16);
            const compressedSize = cd.readUInt32LE(at + 20);
            const size = cd.readUInt32LE(at + 24);
            const nameLength = cd.readUInt16LE(at + 28);
            const extraLength = cd.readUInt16LE(at + 30);
            const commentLength = cd.readUInt16LE(at + 32);
            const localOffset = cd.readUInt32LE(at + 42);
            const name = cd.toString("utf-8", at + 46, at + 46 + nameLength);
            at += 46 + nameLength + extraLength + commentLength;

            const local = Buffer.alloc(30);
            readSync(fd, local, 0, 30, localOffset);
            if (local.readUInt32LE(0) !== 0x04034b50) throw new Error(`${path}: bad local header for ${name}`);
            const dataOffset = localOffset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);

            entries.push({name, method, crc, compressedSize, size, dataOffset});
        }
        return entries;
    } finally {
        closeSync(fd);
    }
}

async function unzip(zipPath, destination, only) {
    const written = [];
    for (const entry of zipEntries(zipPath)) {
        if (entry.name.endsWith("/")) continue;
        const base = entry.name.split("/").pop();
        if (only && !only.includes(base)) continue;

        const relative = normalize(entry.name);
        if (isAbsolute(relative) || relative.split(sep).includes("..")) {
            throw new Error(`${zipPath}: refusing entry outside the target folder: ${entry.name}`);
        }
        if (entry.method !== 0 && entry.method !== 8) {
            throw new Error(`${zipPath}: ${entry.name} uses compression method ${entry.method}`);
        }

        const target = join(destination, only ? base : relative);
        mkdirSync(dirname(target), {recursive: true});

        let crc = 0;
        let size = 0;
        const check = new Transform({
            transform(chunk, _encoding, callback) {
                crc = crc32(chunk, crc);
                size += chunk.length;
                callback(null, chunk);
            },
        });

        const source = entry.compressedSize === 0
            ? Readable.from([])
            : createReadStream(zipPath, {start: entry.dataOffset, end: entry.dataOffset + entry.compressedSize - 1});
        const stages = entry.method === 8 ? [source, createInflateRaw(), check] : [source, check];
        await pipeline(...stages, createWriteStream(target));

        if (size !== entry.size || crc >>> 0 !== entry.crc) {
            throw new Error(`${zipPath}: ${entry.name} failed its size/CRC check`);
        }
        written.push(target);
    }
    return written;
}

function haveCycle(cycle) {
    if (!existsSync(CYCLE_FILE) || readFileSync(CYCLE_FILE, "utf-8").trim() !== cycle) return false;
    const hasShapefile = (dir) => readdirSync(dir, {withFileTypes: true}).some((entry) =>
        entry.isDirectory() ? hasShapefile(join(dir, entry.name)) : entry.name.toLowerCase().endsWith(".shp"));
    return hasShapefile(NASR_DIR) && existsSync(join(NASR_DIR, "CLS_ARSP.csv"));
}

async function main() {
    const cycle = cycleArg ?? currentCycle();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cycle)) {
        console.error(`--cycle must be YYYY-MM-DD, got "${cycle}"`);
        process.exit(1);
    }

    mkdirSync(NASR_DIR, {recursive: true});
    if (!force && haveCycle(cycle)) {
        console.log(`NASR ${cycle} already in data/nasr — nothing to fetch (--force to re-download).`);
        return;
    }

    console.log(`NASR cycle ${cycle}`);
    rmSync(DOWNLOAD_DIR, {recursive: true, force: true});
    mkdirSync(DOWNLOAD_DIR, {recursive: true});

    const files = sources(cycle);
    for (const file of files) {
        console.log(`  ${file.url}`);
        const bytes = await download(file.url, join(DOWNLOAD_DIR, file.name));
        console.log(`  ${(bytes / 1e6).toFixed(1)} MB`);
    }

    // Leftover shapefiles would be picked up alongside the new ones.
    for (const entry of readdirSync(NASR_DIR)) {
        if (!KEEP.has(entry)) rmSync(join(NASR_DIR, entry), {recursive: true, force: true});
    }
    for (const file of files) {
        for (const path of await unzip(join(DOWNLOAD_DIR, file.name), NASR_DIR, file.only)) {
            console.log(`  → ${path.slice(ROOT.length).replaceAll("\\", "/")}`);
        }
    }

    writeFileSync(CYCLE_FILE, `${cycle}\n`);
    rmSync(DOWNLOAD_DIR, {recursive: true, force: true});
    console.log(`NASR ${cycle} ready — run npm run build:airspace`);
}

await main();
