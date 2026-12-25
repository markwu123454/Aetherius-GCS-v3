import {type ReactNode, forwardRef, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState} from "react";
import {useVirtualizer} from "@tanstack/react-virtual";
import {Search} from "@carbon/icons-react";
import {save as saveDialog, open as openDialog} from "@tauri-apps/plugin-dialog";
import {writeTextFile, readTextFile} from "@tauri-apps/plugin-fs";
import {useParamSheet} from "@/lib/params/useParamSheet.ts";
import {
    ALL_GROUPS_KEY,
    groupLabel,
    ParamDef,
    ParamGroup,
    ParamMatch,
    ParamOption,
    searchParams,
    VehicleFirmware,
} from "@/lib/params/paramSheet.ts";
import {formatParamValue, LiveParamEntry} from "@/lib/params/liveParams.ts";
import {useLiveParams} from "@/lib/params/useLiveParams.ts";
import {buildParamDiff, ParamDiffRow, parseParamFile, serializeParamFile} from "@/lib/params/paramFile.ts";
import {useConnection} from "@/lib/vehicle/useConnection.ts";
import {useVehicle} from "@/lib/vehicle/useVehicle.ts";
import {VehicleKind} from "@/lib/vehicle/vehicle.ts";
import {buildGroupTree, findAncestorIds, GroupRelation, GroupTreeNode} from "@/lib/params/groupRelations.ts";
import {ARDUCOPTER_GROUP_RELATIONS} from "@/lib/params/groupRelations.ArduCopter.ts";
import {ARDUPLANE_GROUP_RELATIONS} from "@/lib/params/groupRelations.ArduPlane.ts";
import ParamLoadReview from "./ParamLoadReview.tsx";

const RELATIONS_BY_VEHICLE: Record<VehicleFirmware, GroupRelation[]> = {
    ArduCopter: ARDUCOPTER_GROUP_RELATIONS,
    ArduPlane: ARDUPLANE_GROUP_RELATIONS,
};

function flagsOf(param: ParamDef): {label: string; title: string}[] {
    const flags: {label: string; title: string}[] = [];
    if (param.user === "Advanced") {
        flags.push({label: "ADV", title: "Advanced parameter"});
    }
    if (param.readOnly) {
        flags.push({label: "RO", title: "Read-only"});
    }
    if (param.rebootRequired) {
        flags.push({label: "REBOOT", title: "Requires a reboot to take effect"});
    }
    if (param.calibration) {
        flags.push({label: "CAL", title: "Set by a calibration routine"});
    }
    if (param.volatile) {
        flags.push({label: "VOLATILE", title: "Not persisted to EEPROM"});
    }
    return flags;
}

export function FlagBadges({param}: {param: ParamDef}) {
    const flags = flagsOf(param);
    if (flags.length === 0) {
        return null;
    }
    return (
        <span className="flex shrink-0 gap-1">
            {flags.map((flag) => (
                <span
                    key={flag.label}
                    title={flag.title}
                    className="border border-border-subtle px-1 text-micro text-text-helper"
                >
                    {flag.label}
                </span>
            ))}
        </span>
    );
}

function HighlightMatch({text, query}: {text: string; query: string}) {
    const q = query.trim();
    if (!q) {
        return <>{text}</>;
    }

    const lowerText = text.toLowerCase();
    const lowerQuery = q.toLowerCase();
    const nodes: ReactNode[] = [];
    let cursor = 0;
    let index = lowerText.indexOf(lowerQuery, cursor);
    while (index !== -1) {
        if (index > cursor) {
            nodes.push(text.slice(cursor, index));
        }
        nodes.push(
            <mark key={index} className="bg-state-warn text-background">
                {text.slice(index, index + q.length)}
            </mark>,
        );
        cursor = index + q.length;
        index = lowerText.indexOf(lowerQuery, cursor);
    }
    if (cursor < text.length) {
        nodes.push(text.slice(cursor));
    }
    return <>{nodes}</>;
}

function OptionTable({title, options}: {title: string; options: ParamOption[]}) {
    return (
        <div className="flex flex-col gap-1">
            <span className="text-label text-text-secondary">{title}</span>
            <table className="w-full text-label">
                <tbody>
                    {options.map((option) => (
                        <tr key={option.value} className="border-t border-border-subtle-base">
                            <td className="w-12 py-1 pr-2 font-mono text-text-helper">{option.value}</td>
                            <td className="py-1 text-text-primary">{option.label}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

interface GroupRowProps {
    label: string;
    count: number;
    /**
     * Params in this group itself, not its children. Marks a parent row as selectable in its
     * own right.
     */
    ownCount: number;
    depth: number;
    isActive: boolean;
    selectable: boolean;
    hasToggle: boolean;
    expanded: boolean;
    onToggle: () => void;
    onSelect: () => void;
}

function GroupRow({
    label,
    count,
    depth,
    isActive,
    selectable,
    hasToggle,
    expanded,
    onToggle,
    onSelect,
}: GroupRowProps) {
    const paddingLeft = `${depth * 14}px`;

    const arrow = (
        <span className="flex w-4 shrink-0 items-center justify-center">{hasToggle ? (expanded ? "▾" : "▸") : null}</span>
    );
    const rowLabel = (
        <span className="flex min-w-0 flex-1 items-center justify-between gap-2 pl-2">
            <span className="flex min-w-0 items-center gap-1.5">
                <span className="truncate">{label}</span>
            </span>
            <span className="shrink-0 text-micro text-text-helper">{count}</span>
        </span>
    );

    // The label isn't selectable, so the whole row toggles.
    if (!selectable && hasToggle) {
        return (
            <button
                type="button"
                onClick={onToggle}
                aria-expanded={expanded}
                style={{paddingLeft}}
                className="flex w-full items-center py-1.5 pr-3 text-left text-label whitespace-nowrap text-text-secondary hover:bg-layer-hover-01 hover:text-text-primary"
            >
                {arrow}
                {rowLabel}
            </button>
        );
    }

    // Nothing to click, so no hover state.
    if (!selectable && !hasToggle) {
        return (
            <div
                style={{paddingLeft}}
                className="flex w-full items-center gap-1 py-1.5 pr-3 text-label whitespace-nowrap text-text-helper"
            >
                {arrow}
                {rowLabel}
            </div>
        );
    }

    // The toggle is a separate hit target, so it expands without selecting.
    return (
        <div className="flex w-full items-stretch text-label whitespace-nowrap" style={{paddingLeft}}>
            {hasToggle ? (
                <button
                    type="button"
                    onClick={onToggle}
                    aria-label={expanded ? "Collapse" : "Expand"}
                    className="flex w-4 shrink-0 items-center justify-center text-text-helper hover:text-text-primary"
                >
                    {expanded ? "▾" : "▸"}
                </button>
            ) : (
                <span className="w-4 shrink-0"/>
            )}
            <button
                type="button"
                aria-current={isActive}
                onClick={onSelect}
                className={[
                    "flex min-w-0 flex-1 items-center justify-between gap-2 py-1.5 pr-3 pl-2 text-left",
                    isActive
                        ? "bg-background text-text-primary"
                        : "text-text-secondary hover:bg-layer-hover-01 hover:text-text-primary",
                ].join(" ")}
            >
                <span className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate">{label}</span>
                </span>
                <span className="shrink-0 text-micro text-text-helper">{count}</span>
            </button>
        </div>
    );
}

interface GroupTreeRowsProps {
    node: GroupTreeNode;
    selectedKey: string | null;
    expandedIds: Set<string>;
    onToggle: (id: string) => void;
    onSelect: (key: string) => void;
}

/** Past the depth cap, `buildGroupTree` has already flattened the children, so they always show. */
function GroupTreeRows({node, selectedKey, expandedIds, onToggle, onSelect}: GroupTreeRowsProps) {
    const hasChildren = node.children.length > 0;
    const isOpen = node.flattened || expandedIds.has(node.id);

    return (
        <>
            <GroupRow
                label={node.label}
                count={node.count}
                ownCount={node.ownCount}
                depth={node.depth}
                isActive={node.key !== null && node.key === selectedKey}
                selectable={node.key !== null}
                hasToggle={hasChildren && !node.flattened}
                expanded={isOpen}
                onToggle={() => onToggle(node.id)}
                onSelect={() => {
                    if (node.key !== null) {
                        onSelect(node.key);
                    }
                }}
            />
            {hasChildren &&
                isOpen &&
                node.children.map((child) => (
                    <GroupTreeRows
                        key={child.id}
                        node={child}
                        selectedKey={selectedKey}
                        expandedIds={expandedIds}
                        onToggle={onToggle}
                        onSelect={onSelect}
                    />
                ))}
        </>
    );
}

interface GroupListProps {
    groups: ParamGroup[];
    vehicle: VehicleFirmware;
    selectedKey: string | null;
    onSelect: (key: string) => void;
}

function collectLeaves(nodes: GroupTreeNode[]): {key: string; label: string; count: number; ownCount: number}[] {
    return nodes.flatMap((node) => {
        const own = node.key !== null ? [{key: node.key, label: node.label, count: node.count, ownCount: node.ownCount}] : [];
        return [...own, ...collectLeaves(node.children)];
    });
}

/** Filtering shows matches as one flat list, ignoring the hierarchy. */
function GroupList({groups, vehicle, selectedKey, onSelect}: GroupListProps) {
    const [filter, setFilter] = useState("");
    const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());

    const tree = useMemo(() => buildGroupTree(groups, RELATIONS_BY_VEHICLE[vehicle]), [groups, vehicle]);
    const totalParams = useMemo(() => groups.reduce((sum, g) => sum + g.params.length, 0), [groups]);

    const toggle = (id: string) => {
        setExpandedIds((prev) => {
            const next = new Set(prev);
            if (next.has(id)) {
                next.delete(id);
            } else {
                next.add(id);
            }
            return next;
        });
    };

    // Reveals the selected group however it was selected.
    useEffect(() => {
        if (!selectedKey || selectedKey === ALL_GROUPS_KEY) {
            return;
        }
        const ancestors = findAncestorIds(tree, selectedKey);
        if (ancestors && ancestors.length > 0) {
            setExpandedIds((prev) => {
                const next = new Set(prev);
                ancestors.forEach((id) => next.add(id));
                return next;
            });
        }
    }, [selectedKey, tree]);

    const filterQuery = filter.trim().toLowerCase();
    const filteredLeaves = useMemo(() => {
        if (!filterQuery) {
            return null;
        }
        return collectLeaves(tree).filter((leaf) => leaf.label.toLowerCase().includes(filterQuery));
    }, [tree, filterQuery]);

    return (
        <div className="flex h-full w-48 shrink-0 flex-col border-r border-border-subtle bg-layer-01">
            <div className="shrink-0 border-b border-border-subtle p-2">
                <input
                    type="text"
                    value={filter}
                    onChange={(event) => setFilter(event.target.value)}
                    placeholder="Filter groups…"
                    className="h-control-sm w-full border border-border-subtle bg-background px-2 text-body text-text-primary placeholder:text-text-helper focus-visible:outline-none"
                />
            </div>
            <div className="min-h-0 flex-1 overflow-auto">
                {/* Above the filter, so a search can't hide it. */}
                <button
                    type="button"
                    aria-current={selectedKey === ALL_GROUPS_KEY}
                    onClick={() => onSelect(ALL_GROUPS_KEY)}
                    className={[
                        "flex w-full items-center justify-between gap-2 border-b border-border-subtle px-3 py-1.5 text-left text-label whitespace-nowrap",
                        selectedKey === ALL_GROUPS_KEY
                            ? "bg-background text-text-primary"
                            : "text-text-secondary hover:bg-layer-hover-01 hover:text-text-primary",
                    ].join(" ")}
                >
                    <span className="truncate">All</span>
                    <span className="shrink-0 text-micro text-text-helper">{totalParams}</span>
                </button>

                {filteredLeaves
                    ? filteredLeaves.map((leaf) => (
                          <GroupRow
                              key={leaf.key}
                              label={leaf.label}
                              count={leaf.count}
                              ownCount={leaf.ownCount}
                              depth={0}
                              isActive={leaf.key === selectedKey}
                              selectable
                              hasToggle={false}
                              expanded={false}
                              onToggle={() => {}}
                              onSelect={() => onSelect(leaf.key)}
                          />
                      ))
                    : tree.map((node) => (
                          <GroupTreeRows
                              key={node.id}
                              node={node}
                              selectedKey={selectedKey}
                              expandedIds={expandedIds}
                              onToggle={toggle}
                              onSelect={onSelect}
                          />
                      ))}
            </div>
        </div>
    );
}

interface ParamRowsProps {
    rows: ParamMatch[];
    showGroup: boolean;
    selected: ParamMatch | null;
    onSelect: (match: ParamMatch) => void;
    live: Map<string, LiveParamEntry>;
    query: string;
}

/** A grid rather than a `<table>`, because `<tbody>` can't hold virtualized rows. */
const GRID_TEMPLATE_WITH_GROUP = "minmax(180px,1.3fr) 120px minmax(200px,1.6fr) 130px 90px";
const GRID_TEMPLATE_NO_GROUP = "minmax(180px,1.3fr) minmax(200px,1.6fr) 130px 90px";

const ROW_HEIGHT_ESTIMATE = 33;

const ParamTableRow = forwardRef<HTMLDivElement, {
    index: number;
    row: ParamMatch;
    showGroup: boolean;
    isActive: boolean;
    liveEntry: LiveParamEntry | undefined;
    query: string;
    gridTemplate: string;
    top: number;
    onSelect: () => void;
    /** Rendered invisibly once to measure the row height; see `ParamRows`. */
    probe?: boolean;
}>(function ParamTableRow({index, row, showGroup, isActive, liveEntry, query, gridTemplate, top, onSelect, probe}, ref) {
    return (
        <div
            ref={ref}
            data-index={index}
            role="button"
            tabIndex={probe ? -1 : 0}
            aria-hidden={probe}
            aria-pressed={isActive}
            onClick={probe ? undefined : onSelect}
            onKeyDown={
                probe
                    ? undefined
                    : (event) => {
                          if (event.key === "Enter" || event.key === " ") {
                              event.preventDefault();
                              onSelect();
                          }
                      }
            }
            style={{gridTemplateColumns: gridTemplate, transform: `translateY(${top}px)`}}
            className={[
                "absolute left-0 top-0 grid w-full items-center border-b border-border-subtle-base",
                probe ? "invisible" : "cursor-pointer",
                !probe && isActive ? "bg-layer-hover-01" : "",
                !probe && !isActive ? "hover:bg-layer-hover-01" : "",
            ].join(" ")}
        >
            <div className="flex min-w-0 items-center gap-2 px-3 py-1.5">
                <span className="truncate font-mono text-text-primary">
                    <HighlightMatch text={row.param.name} query={query}/>
                </span>
                <FlagBadges param={row.param}/>
            </div>
            {showGroup && (
                <div className="truncate px-3 py-1.5 text-text-helper">{groupLabel(row.group)}</div>
            )}
            <div className="truncate px-3 py-1.5 text-text-secondary">
                <HighlightMatch text={row.param.humanName} query={query}/>
            </div>
            <div
                className={[
                    "truncate px-3 py-1.5 font-mono",
                    liveEntry ? "text-text-primary" : "text-text-disabled",
                ].join(" ")}
                title={liveEntry ? undefined : "Not read from the vehicle yet"}
            >
                {liveEntry ? formatParamValue(liveEntry) : "—"}
            </div>
            <div className="truncate px-3 py-1.5 text-text-helper">{row.param.unitText ?? row.param.units ?? ""}</div>
        </div>
    );
});

/**
 * Virtualized, since there can be ~5000 rows. The row height is measured before the virtualizer
 * starts: it keeps the first size it gets for each index, so correcting a guess later would
 * make rows drift.
 */
function ParamRows({rows, showGroup, selected, onSelect, live, query}: ParamRowsProps) {
    const scrollRef = useRef<HTMLDivElement | null>(null);
    const probeRef = useRef<HTMLDivElement | null>(null);
    const [rowHeight, setRowHeight] = useState<number | null>(null);

    useLayoutEffect(() => {
        if (rowHeight === null && probeRef.current) {
            setRowHeight(probeRef.current.getBoundingClientRect().height || ROW_HEIGHT_ESTIMATE);
        }
    }, [rowHeight]);

    // Empty until the row height is known.
    const virtualizer = useVirtualizer({
        count: rowHeight === null ? 0 : rows.length,
        getScrollElement: () => scrollRef.current,
        estimateSize: () => rowHeight ?? ROW_HEIGHT_ESTIMATE,
        overscan: 12,
    });

    // A scroll position from a longer list could be past the end of a shorter one.
    useEffect(() => {
        scrollRef.current?.scrollTo({top: 0});
    }, [rows]);

    const gridTemplate = showGroup ? GRID_TEMPLATE_WITH_GROUP : GRID_TEMPLATE_NO_GROUP;
    const probeRow = rows[0];

    return (
        <div ref={scrollRef} className="h-full w-full overflow-auto">
            <div
                className="sticky top-0 z-10 grid border-b border-border-subtle bg-layer-01 text-left text-label text-text-helper"
                style={{gridTemplateColumns: gridTemplate}}
            >
                <div className="px-3 py-2">Name</div>
                {showGroup && <div className="px-3 py-2">Group</div>}
                <div className="px-3 py-2">Human name</div>
                <div className="px-3 py-2">Value</div>
                <div className="px-3 py-2">Units</div>
            </div>

            {rowHeight === null && probeRow && (
                <ParamTableRow
                    ref={probeRef}
                    probe
                    index={0}
                    row={probeRow}
                    showGroup={showGroup}
                    isActive={false}
                    liveEntry={live.get(probeRow.param.name)}
                    query={query}
                    gridTemplate={gridTemplate}
                    top={0}
                    onSelect={() => {}}
                />
            )}

            {rowHeight !== null && (
                <div className="relative w-full" style={{height: virtualizer.getTotalSize()}}>
                    {virtualizer.getVirtualItems().map((virtualRow) => {
                        const row = rows[virtualRow.index];
                        const isActive = selected?.param.name === row.param.name && selected?.group === row.group;
                        return (
                            <ParamTableRow
                                key={virtualRow.key}
                                index={virtualRow.index}
                                row={row}
                                showGroup={showGroup}
                                isActive={isActive}
                                liveEntry={live.get(row.param.name)}
                                query={query}
                                gridTemplate={gridTemplate}
                                top={virtualRow.start}
                                onSelect={() => onSelect(row)}
                            />
                        );
                    })}
                </div>
            )}
        </div>
    );
}

type ValueInputMode = "structured" | "manual";

interface ParamValueInputProps {
    param: ParamDef;
    liveEntry: LiveParamEntry | undefined;
    connected: boolean;
    onSet: (name: string, value: number) => Promise<number>;
}

/**
 * Falls back to Manual when the live value can't be shown by the dropdown or checkboxes: an
 * undocumented enum value or bit.
 */
function ParamValueInput({param, liveEntry, connected, onSet}: ParamValueInputProps) {
    const structured = Boolean(param.values || param.bitmask);

    const documentedMask = useMemo(
        () => (param.bitmask ?? []).reduce((mask, bit) => mask | (1 << bit.value), 0),
        [param.bitmask],
    );
    const liveRounded = liveEntry ? Math.round(liveEntry.value) : null;
    const matchesOption =
        param.values?.some((option) => liveEntry !== undefined && Math.abs(option.value - liveEntry.value) < 1e-6) ??
        false;
    const hasStrayBits = Boolean(param.bitmask) && liveRounded !== null && (liveRounded & ~documentedMask) !== 0;
    const fallsBackToManual = liveEntry !== undefined && ((param.values !== undefined && !matchesOption) || hasStrayBits);

    const [mode, setMode] = useState<ValueInputMode>(structured && !fallsBackToManual ? "structured" : "manual");
    const [manualValue, setManualValue] = useState(() => (liveEntry ? formatParamValue(liveEntry) : ""));
    const [selectedOption, setSelectedOption] = useState(() =>
        liveEntry && matchesOption ? String(liveRounded) : "",
    );
    const [checkedBits, setCheckedBits] = useState<Set<number>>(() => {
        if (!param.bitmask || liveRounded === null) {
            return new Set();
        }
        return new Set(param.bitmask.filter((bit) => (liveRounded & (1 << bit.value)) !== 0).map((bit) => bit.value));
    });
    const [pending, setPending] = useState(false);
    const [result, setResult] = useState<{ok: true; value: number} | {ok: false; message: string} | null>(null);

    const bitmaskTotal = useMemo(
        () => [...checkedBits].reduce((sum, bit) => sum + 2 ** bit, 0),
        [checkedBits],
    );

    const draft: number | null =
        !structured || mode === "manual"
            ? manualValue.trim() === ""
                ? null
                : Number(manualValue)
            : param.values
              ? selectedOption === ""
                  ? null
                  : Number(selectedOption)
              : bitmaskTotal;

    const canSet = connected && !param.readOnly && draft !== null && !Number.isNaN(draft) && !pending;

    const handleSet = async () => {
        if (draft === null) {
            return;
        }
        setPending(true);
        setResult(null);
        try {
            const confirmed = await onSet(param.name, draft);
            setResult({ok: true, value: confirmed});
            // Sync every control, not just the visible one, or switching modes would show a
            // stale value.
            const confirmedRounded = Math.round(confirmed);
            setManualValue(formatParamValue({value: confirmed, paramType: liveEntry?.paramType ?? "REAL32"}));
            if (param.values) {
                const matchesConfirmed = param.values.some((option) => Math.abs(option.value - confirmed) < 1e-6);
                setSelectedOption(matchesConfirmed ? String(confirmedRounded) : "");
            }
            if (param.bitmask) {
                setCheckedBits(
                    new Set(
                        param.bitmask.filter((bit) => (confirmedRounded & (1 << bit.value)) !== 0).map((bit) => bit.value),
                    ),
                );
            }
        } catch (error) {
            setResult({ok: false, message: error instanceof Error ? error.message : String(error)});
        } finally {
            setPending(false);
        }
    };

    const setButtonTitle = param.readOnly
        ? "This parameter is read-only"
        : !connected
          ? "Not connected to a vehicle"
          : undefined;

    return (
        <div className="flex flex-col gap-2 border-t border-border-subtle-base py-2">
            <div className="flex items-center justify-between">
                <span className="text-label text-text-helper">Value</span>
                {structured && (
                    <div className="flex gap-1 text-micro">
                        <button
                            type="button"
                            aria-pressed={mode === "structured"}
                            onClick={() => setMode("structured")}
                            className={[
                                "border px-1.5 py-0.5",
                                mode === "structured"
                                    ? "border-border-strong text-text-primary"
                                    : "border-transparent text-text-helper hover:text-text-primary",
                            ].join(" ")}
                        >
                            {param.bitmask ? "Bits" : "Select"}
                        </button>
                        <button
                            type="button"
                            aria-pressed={mode === "manual"}
                            onClick={() => setMode("manual")}
                            className={[
                                "border px-1.5 py-0.5",
                                mode === "manual"
                                    ? "border-border-strong text-text-primary"
                                    : "border-transparent text-text-helper hover:text-text-primary",
                            ].join(" ")}
                        >
                            Manual
                        </button>
                    </div>
                )}
            </div>

            {(!structured || mode === "manual") && (
                <input
                    type="number"
                    value={manualValue}
                    onChange={(event) => setManualValue(event.target.value)}
                    min={param.range?.[0]}
                    max={param.range?.[1]}
                    step={param.increment ?? "any"}
                    placeholder={liveEntry ? undefined : "— not read yet"}
                    disabled={param.readOnly}
                    className="h-control-sm w-full border border-border-subtle bg-background px-2 font-mono text-body text-text-primary placeholder:text-text-disabled focus-visible:outline-none disabled:text-text-disabled"
                />
            )}

            {structured && mode === "structured" && param.values && (
                <select
                    value={selectedOption}
                    onChange={(event) => setSelectedOption(event.target.value)}
                    disabled={param.readOnly}
                    className="h-control-sm w-full border border-border-subtle bg-background px-2 text-body text-text-primary focus-visible:outline-none disabled:text-text-disabled"
                >
                    <option value="" disabled>
                        {liveEntry ? "— unrecognized value —" : "— not read yet —"}
                    </option>
                    {param.values.map((option) => (
                        <option key={option.value} value={option.value}>
                            {option.value} — {option.label}
                        </option>
                    ))}
                </select>
            )}

            {structured && mode === "structured" && !param.values && param.bitmask && (
                <div className="flex flex-col gap-1">
                    {param.bitmask.map((bit) => (
                        <label key={bit.value} className="flex items-center gap-2 text-label text-text-secondary">
                            <input
                                type="checkbox"
                                checked={checkedBits.has(bit.value)}
                                disabled={param.readOnly}
                                onChange={(event) =>
                                    setCheckedBits((prev) => {
                                        const next = new Set(prev);
                                        if (event.target.checked) {
                                            next.add(bit.value);
                                        } else {
                                            next.delete(bit.value);
                                        }
                                        return next;
                                    })
                                }
                            />
                            {bit.label}
                        </label>
                    ))}
                    {hasStrayBits && (
                        <span className="text-micro text-state-warn">
                            The live value has bits set beyond these — switch to Manual to see the raw number.
                        </span>
                    )}
                    <span className="font-mono text-micro text-text-helper">= {bitmaskTotal}</span>
                </div>
            )}

            <div className="flex items-center gap-2">
                <button
                    type="button"
                    disabled={!canSet}
                    title={setButtonTitle}
                    onClick={handleSet}
                    className="h-control-sm w-fit border border-border-subtle px-3 text-label text-text-primary hover:enabled:bg-layer-hover-01 disabled:text-text-disabled"
                >
                    {pending ? "Setting…" : "Set"}
                </button>
                {result && (
                    <span className={`text-label ${result.ok ? "text-state-ok" : "text-state-danger"}`}>
                        {result.ok
                            ? `Set to ${formatParamValue({value: result.value, paramType: liveEntry?.paramType ?? "REAL32"})}`
                            : result.message}
                    </span>
                )}
            </div>
        </div>
    );
}

interface ParamDetailProps {
    match: ParamMatch | null;
    live: Map<string, LiveParamEntry>;
    connected: boolean;
    onSet: (name: string, value: number) => Promise<number>;
}

function ParamDetail({match, live, connected, onSet}: ParamDetailProps) {
    if (!match) {
        return (
            <div className="flex h-full w-80 shrink-0 items-center justify-center border-l border-border-subtle bg-layer-01 p-6 text-center text-label text-text-helper">
                No parameter selected
            </div>
        );
    }

    const {param, group} = match;

    return (
        <div className="flex h-full w-80 shrink-0 flex-col gap-4 overflow-auto border-l border-border-subtle bg-layer-01 p-4">
            <div>
                <div className="text-micro text-text-helper uppercase">{groupLabel(group)}</div>
                <div className="font-mono text-heading text-text-primary">{param.name}</div>
                <div className="text-body text-text-secondary">{param.humanName}</div>
            </div>

            <FlagBadges param={param}/>

            <p className="text-body text-text-secondary">{param.description}</p>

            <ParamValueInput
                key={`${group}:${param.name}`}
                param={param}
                liveEntry={live.get(param.name)}
                connected={connected}
                onSet={onSet}
            />

                <div className="flex flex-col gap-1 text-label">
                {(param.units || param.unitText) && (
                    <div className="flex items-center justify-between border-t border-border-subtle-base py-1">
                        <span className="text-text-helper">Units</span>
                        <span className="text-text-primary">{param.unitText ?? param.units}</span>
                    </div>
                )}
                {param.range && (
                    <div className="flex items-center justify-between border-t border-border-subtle-base py-1">
                        <span className="text-text-helper">Range</span>
                        <span className="font-mono text-text-primary">
                            {param.range[0]} – {param.range[1]}
                        </span>
                    </div>
                )}
                {param.increment !== undefined && (
                    <div className="flex items-center justify-between border-t border-border-subtle-base py-1">
                        <span className="text-text-helper">Increment</span>
                        <span className="font-mono text-text-primary">{param.increment}</span>
                    </div>
                )}
            </div>

            {param.values && <OptionTable title="Values" options={param.values}/>}
            {param.bitmask && <OptionTable title="Bitmask" options={param.bitmask}/>}
        </div>
    );
}

/** Rover/Sub/AntennaTracker report as "other" and have no sheet. */
function firmwareOf(kind: VehicleKind | null): VehicleFirmware | null {
    if (kind === "multirotor") {
        return "ArduCopter";
    }
    if (kind === "plane") {
        return "ArduPlane";
    }
    return null;
}

const BROWSABLE_FIRMWARE: VehicleFirmware[] = ["ArduCopter", "ArduPlane"];

/** Without a vehicle this is still a reference, with the firmware picked by hand. */
export default function ParametersPage() {
    const connection = useConnection();
    const vehicleTelemetry = useVehicle();
    const connected = connection.status === "connected";
    // `vehicleKind` outlives a disconnect, so check `connected` separately.
    const [browseFirmware, setBrowseFirmware] = useState<VehicleFirmware | null>(null);
    const firmware = connected
        ? firmwareOf(vehicleTelemetry.vehicleKind)
        : (browseFirmware ?? firmwareOf(vehicleTelemetry.vehicleKind) ?? "ArduCopter");

    const state = useParamSheet(firmware);
    const live = useLiveParams();

    const [selectedGroupKey, setSelectedGroupKey] = useState<string | null>(null);
    const [query, setQuery] = useState("");
    const [selected, setSelected] = useState<ParamMatch | null>(null);
    const [fileError, setFileError] = useState<string | null>(null);
    const [reviewing, setReviewing] = useState<{fileName: string; rows: ParamDiffRow[]} | null>(null);

    const handleSave = async () => {
        setFileError(null);
        try {
            const path = await saveDialog({
                defaultPath: `${firmware ?? "params"}.param`,
                filters: [{name: "Parameter file", extensions: ["param", "txt"]}],
            });
            if (!path) return;
            await writeTextFile(path, serializeParamFile(live.values, firmware ?? "unknown"));
        } catch (error) {
            setFileError(error instanceof Error ? error.message : String(error));
        }
    };

    const handleLoad = async () => {
        setFileError(null);
        try {
            const path = await openDialog({
                multiple: false,
                filters: [{name: "Parameter file", extensions: ["param", "txt"]}],
            });
            if (!path || Array.isArray(path)) return;
            const text = await readTextFile(path);
            const entries = parseParamFile(text);
            if (entries.length === 0) {
                setFileError("No parameter lines found in that file.");
                return;
            }
            const groups = state.status === "ready" ? state.sheet.groups : null;
            const rows = buildParamDiff(entries, live.values, groups);
            const fileName = path.split(/[\\/]/).pop() ?? path;
            setReviewing({fileName, rows});
        } catch (error) {
            setFileError(error instanceof Error ? error.message : String(error));
        }
    };

    // The previous firmware's selection no longer applies.
    useEffect(() => {
        setSelectedGroupKey(firmware);
        setSelected(null);
        setQuery("");
        setReviewing(null);
    }, [firmware]);

    // Filtering thousands of rows would block typing; the table dims while it catches up.
    const deferredQuery = useDeferredValue(query);
    const isSearchStale = query !== deferredQuery;

    const searchResults = useMemo(() => {
        if (state.status !== "ready") {
            return [];
        }
        return searchParams(state.sheet, deferredQuery);
    }, [state, deferredQuery]);

    const groupRows: ParamMatch[] = useMemo(() => {
        if (state.status !== "ready" || !selectedGroupKey) {
            return [];
        }
        if (selectedGroupKey === ALL_GROUPS_KEY) {
            return state.sheet.groups.flatMap((group) =>
                group.params.map((param) => ({group: group.key, param})),
            );
        }
        const group = state.sheet.groups.find((g) => g.key === selectedGroupKey);
        return group ? group.params.map((param) => ({group: group.key, param})) : [];
    }, [state, selectedGroupKey]);

    const searching = query.trim().length > 0;
    const rows = searching ? searchResults : groupRows;
    // Only when the selection doesn't already imply the group.
    const showGroup = searching || selectedGroupKey === ALL_GROUPS_KEY;

    // Before the `!connected` guard, so a link dropping mid-review doesn't discard the diff.
    if (reviewing) {
        return (
            <ParamLoadReview
                fileName={reviewing.fileName}
                rows={reviewing.rows}
                connected={connected}
                armed={vehicleTelemetry.armed}
                onSet={live.setParam}
                onClose={() => setReviewing(null)}
            />
        );
    }

    if (state.status === "idle") {
        return (
            <div className="flex h-full w-full items-center justify-center text-label text-text-helper">
                {vehicleTelemetry.vehicleKind === "other"
                    ? "This vehicle type isn't supported by the parameter reference yet."
                    : "Waiting for the vehicle to report its type…"}
            </div>
        );
    }

    return (
        <div className="flex h-full w-full">
            {state.status === "loading" && (
                <div className="flex flex-1 items-center justify-center text-label text-text-helper">
                    Loading {firmware} parameter reference…
                </div>
            )}

            {state.status === "error" && (
                <div className="flex flex-1 items-center justify-center text-label text-state-danger">
                    {state.message}
                </div>
            )}

            {state.status === "ready" && (
                <>
                    <GroupList
                        groups={state.sheet.groups}
                        vehicle={state.sheet.vehicle}
                        selectedKey={selectedGroupKey}
                        onSelect={(key) => {
                            setSelectedGroupKey(key);
                            setQuery("");
                        }}
                    />

                    <div className="flex min-w-0 flex-1 flex-col">
                        <div className="flex shrink-0 items-center gap-2 border-b border-border-subtle p-2">
                            <Search size={16} className="shrink-0 text-text-helper"/>
                            <input
                                type="text"
                                value={query}
                                onChange={(event) => setQuery(event.target.value)}
                                placeholder={`Search all ${state.sheet.groups.reduce((n, g) => n + g.params.length, 0)} ${firmware} parameters…`}
                                className="h-control-sm w-full bg-transparent text-body text-text-primary placeholder:text-text-helper focus-visible:outline-none"
                            />
                            <span className="shrink-0 text-label text-text-helper">
                                {searching ? `${rows.length} matches` : `${rows.length} parameters`}
                            </span>
                            {connected ? (
                                <>
                                    <span className="shrink-0 text-label text-text-helper">
                                        {live.total !== null ? `${live.values.size}/${live.total} read` : "Reading…"}
                                    </span>
                                    <button
                                        type="button"
                                        onClick={live.refresh}
                                        className="h-control-sm border border-border-subtle px-3 text-label text-text-primary hover:bg-layer-hover-01"
                                    >
                                        Refresh
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => void handleSave()}
                                        className="h-control-sm border border-border-subtle px-3 text-label text-text-primary hover:bg-layer-hover-01"
                                    >
                                        Save…
                                    </button>
                                </>
                            ) : (
                                <div className="flex shrink-0 border border-border-subtle" role="radiogroup" aria-label="Firmware">
                                    {BROWSABLE_FIRMWARE.map((option) => (
                                        <button
                                            key={option}
                                            type="button"
                                            role="radio"
                                            aria-checked={firmware === option}
                                            onClick={() => setBrowseFirmware(option)}
                                            className={`h-control-sm px-3 text-label ${
                                                firmware === option
                                                    ? "bg-layer-02 text-text-primary"
                                                    : "text-text-secondary hover:bg-layer-hover-01"
                                            }`}
                                        >
                                            {option}
                                        </button>
                                    ))}
                                </div>
                            )}
                            <button
                                type="button"
                                onClick={() => void handleLoad()}
                                className="h-control-sm border border-border-subtle px-3 text-label text-text-primary hover:bg-layer-hover-01"
                            >
                                Load…
                            </button>
                        </div>
                        {fileError && (
                            <div className="shrink-0 border-b border-border-subtle bg-layer-02 px-3 py-1.5 text-label text-state-danger">
                                {fileError}
                            </div>
                        )}
                        <div className={["min-h-0 flex-1 transition-opacity duration-100", isSearchStale ? "opacity-60" : ""].join(" ")}>
                            <ParamRows
                                rows={rows}
                                showGroup={showGroup}
                                selected={selected}
                                onSelect={setSelected}
                                live={live.values}
                                query={searching ? deferredQuery : ""}
                            />
                        </div>
                    </div>

                    <ParamDetail match={selected} live={live.values} connected={connected} onSet={live.setParam}/>
                </>
            )}
        </div>
    );
}
