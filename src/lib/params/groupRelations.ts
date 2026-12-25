import {groupLabel, ParamGroup} from "./paramSheet.ts";

/** Tree-building only; the relations are in `groupRelations.{shared,ArduCopter,ArduPlane}.ts`. */

/** A group key, or a nested relation. */
export type GroupNode = string | GroupRelation;

export type GroupRelation =
    /** Repeated instances (channels, sensors, ports), kept in authored order. */
    | {type: "sequential"; label: string; members: GroupNode[]}
    /** `parent` is a real group and the rest are its sub-tables, e.g. `INS4_` and `INS4_TCAL_`. */
    | {type: "parentChild"; label: string; parent: string; children: GroupNode[]};

export interface GroupTreeNode {
    /** Built from keys and labels, not position, so expand state survives a firmware switch. */
    id: string;
    /** The group this row selects, or `null` if it only holds children. */
    key: string | null;
    label: string;
    count: number;
    /** The part of `count` in `key` itself; 0 for a pure label. */
    ownCount: number;
    depth: number;
    children: GroupTreeNode[];
    /** Past `maxDepth`: shown as a leaf, with its children in the same flat list. */
    flattened: boolean;
}

/** Caps cases like OSD, which is really 4 deep. */
export const DEFAULT_MAX_EXPANDABLE_DEPTH = 2;

function flattenToLeaves(nodes: GroupTreeNode[], depth: number): GroupTreeNode[] {
    // Virtual nodes disappear when flattened. Depth is rewritten so descendants aren't
    // indented.
    return nodes.flatMap((node) =>
        node.key === null
            ? flattenToLeaves(node.children, depth)
            : [{...node, depth, children: [], flattened: true}],
    );
}

function convert(
    node: GroupNode,
    depth: number,
    parentId: string,
    counts: Map<string, number>,
    used: Set<string>,
    maxDepth: number,
): GroupTreeNode | null {
    if (typeof node === "string") {
        const count = counts.get(node);
        if (count === undefined) {
            return null; // this vehicle's sheet doesn't have this group
        }
        used.add(node);
        return {
            id: `${parentId}/${node}`,
            key: node,
            label: groupLabel(node),
            count,
            ownCount: count,
            depth,
            children: [],
            flattened: depth >= maxDepth,
        };
    }

    const id = `${parentId}/${node.label}`;
    const rawChildren =
        node.type === "sequential"
            ? node.members
            : node.children;
    const parentKey = node.type === "parentChild" ? node.parent : null;

    if (parentKey !== null && counts.get(parentKey) === undefined) {
        return null;
    }
    if (parentKey !== null) {
        used.add(parentKey);
    }

    const children = rawChildren
        .map((child) => convert(child, depth + 1, id, counts, used, maxDepth))
        .filter((child): child is GroupTreeNode => child !== null);

    if (parentKey === null && children.length === 0) {
        return null; // a sequential family with nothing left to show
    }

    const ownCount = parentKey !== null ? (counts.get(parentKey) ?? 0) : 0;
    const count = ownCount + children.reduce((sum, child) => sum + child.count, 0);
    const flattened = depth >= maxDepth;

    return {
        id,
        key: parentKey,
        label: node.label,
        count,
        ownCount,
        depth,
        children: flattened ? flattenToLeaves(children, depth + 1) : children,
        flattened,
    };
}

/** Groups the relations don't mention stay flat at the top level. */
export function buildGroupTree(
    groups: ParamGroup[],
    relations: GroupRelation[],
    maxDepth: number = DEFAULT_MAX_EXPANDABLE_DEPTH,
): GroupTreeNode[] {
    const counts = new Map(groups.map((g) => [g.key, g.params.length]));
    const used = new Set<string>();

    const relationNodes = relations
        .map((relation) => convert(relation, 0, "", counts, used, maxDepth))
        .filter((node): node is GroupTreeNode => node !== null);

    const rest = groups
        .filter((g) => !used.has(g.key))
        .map(
            (g): GroupTreeNode => ({
                id: `/${g.key}`,
                key: g.key,
                label: groupLabel(g.key),
                count: g.params.length,
                ownCount: g.params.length,
                depth: 0,
                children: [],
                flattened: true,
            }),
        );

    // Only the top level is alphabetical; nested children keep their authored order.
    return [...relationNodes, ...rest].sort((a, b) => a.label.localeCompare(b.label));
}

/** Root first, or `null` if `key` isn't in the tree. Expanding these reveals the selection. */
export function findAncestorIds(nodes: GroupTreeNode[], key: string): string[] | null {
    for (const node of nodes) {
        if (node.key === key) {
            return [];
        }
        const nested = findAncestorIds(node.children, key);
        if (nested) {
            return [node.id, ...nested];
        }
    }
    return null;
}
