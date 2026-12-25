import {RefObject, useEffect, useRef, useState} from "react";
import {Map, type RasterSourceSpecification, type StyleSpecification} from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import {useSettings} from "@/lib/settings/useSettings.ts";
import type {MapBaseLayer, MapRegionalLayers} from "@/lib/settings/settings.ts";
import {ensureTileCacheProtocol, maybeCachedTileUrl, updateMapCacheSettings} from "@/lib/map/tileCache.ts";

const OPENFREEMAP_STYLE_URL = "https://tiles.openfreemap.org/styles/liberty";

function buildEsriStyle(): StyleSpecification {
    return {
        version: 8,
        sources: {
            "esri": {
                type: "raster",
                tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"],
                tileSize: 256,
                maxzoom: 19,
                attribution: "Tiles &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community",
            },
        },
        layers: [{
            id: "esri-layer",
            type: "raster",
            source: "esri",
            paint: {"raster-fade-duration": 0},
        }],
    };
}

type RegionalKey = keyof MapRegionalLayers;

const REGIONAL_CONFIGS: Record<RegionalKey, {sourceId: string; layerId: string; source: RasterSourceSpecification}> = {
    usgsNaip: {
        sourceId: "regional-usgs-naip",
        layerId: "regional-usgs-naip",
        source: {
            type: "raster",
            tiles: ["https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}"],
            tileSize: 256,
            maxzoom: 16,
            bounds: [-180, 17, -60, 73], // US including Alaska and Hawaii
            attribution: "USGS, The National Map",
        },
    },
    statkart: {
        sourceId: "regional-statkart",
        layerId: "regional-statkart",
        source: {
            type: "raster",
            tiles: ["https://opencache.statkart.no/gatekeeper/gk/gk.open_gmaps?layers=topo4&zoom={z}&x={x}&y={y}"],
            tileSize: 256,
            bounds: [4.0, 57.0, 32.0, 72.0], // Norway
            attribution: "© Kartverket",
        },
    },
    japanGsi: {
        sourceId: "regional-japan-gsi",
        layerId: "regional-japan-gsi",
        source: {
            type: "raster",
            tiles: ["https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/{z}/{x}/{y}.jpg"],
            tileSize: 256,
            maxzoom: 18,
            bounds: [122.0, 20.0, 154.0, 46.0], // Japan
            attribution: "© 国土地理院",
        },
    },
};

export interface BaseMap {
    containerRef: RefObject<HTMLDivElement | null>;
    mapRef: RefObject<Map | null>;
    /** Sources and layers can only be added once this is true. */
    styleReady: boolean;
}

export function useBaseMap(): BaseMap {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const mapRef = useRef<Map | null>(null);
    const [styleReady, setStyleReady] = useState(false);
    // Not a "skip the first run" flag, which StrictMode's double effects would break.
    const appliedBaseRef = useRef<MapBaseLayer | null>(null);
    // True from setStyle() until `style.load`. The map's one-time `load` can fire in between
    // and must not mark the outgoing style ready.
    const switchingStyleRef = useRef(false);
    const {
        mapBaseLayer, mapRegionalLayers,
        mapCacheMode, mapCacheMaxSizeMb, mapCacheMaxAgeDays, mapCacheMinZoom, mapCacheMaxZoom, mapCacheProviders,
    } = useSettings();

    // The protocol handler is shared by every map, so settings are pushed into it.
    useEffect(() => {
        updateMapCacheSettings({
            mode: mapCacheMode,
            maxSizeMb: mapCacheMaxSizeMb,
            maxAgeDays: mapCacheMaxAgeDays,
            minZoom: mapCacheMinZoom,
            maxZoom: mapCacheMaxZoom,
            providers: mapCacheProviders,
        });
    }, [mapCacheMode, mapCacheMaxSizeMb, mapCacheMaxAgeDays, mapCacheMinZoom, mapCacheMaxZoom, mapCacheProviders]);

    // Settings load async, so this may start on the default base layer; the switch effect below
    // corrects it.
    useEffect(() => {
        if (!containerRef.current || mapRef.current) return;

        ensureTileCacheProtocol();

        const initialStyle: StyleSpecification | string =
            mapBaseLayer === "openfreemap" ? OPENFREEMAP_STYLE_URL : buildEsriStyle();
        appliedBaseRef.current = mapBaseLayer;
        switchingStyleRef.current = false;

        mapRef.current = new Map({
            container: containerRef.current,
            style: typeof initialStyle === "string" ? initialStyle : structuredClone(initialStyle),
            center: [0, 20],
            zoom: 2,
            transformRequest: (url, resourceType) =>
                resourceType === "Tile" ? {url: maybeCachedTileUrl(url)} : {url},
        });

        mapRef.current.on("error", (e) => {
            console.error("Map error:", e);
        });

        mapRef.current.on("load", () => {
            if (!switchingStyleRef.current) setStyleReady(true);
        });

        const resizeObserver = new ResizeObserver(() => {
            const map = mapRef.current;
            if (!map) return;
            map.resize();
            map.redraw();
        });

        resizeObserver.observe(containerRef.current);

        return () => {
            resizeObserver.disconnect();
            mapRef.current?.remove();
            mapRef.current = null;
            setStyleReady(false);
        };
    }, []); // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => {
        const map = mapRef.current;
        if (!map || appliedBaseRef.current === mapBaseLayer) return;
        appliedBaseRef.current = mapBaseLayer;

        setStyleReady(false);
        switchingStyleRef.current = true;
        map.once("style.load", () => {
            switchingStyleRef.current = false;
            setStyleReady(true);
        });
        const style: StyleSpecification | string =
            mapBaseLayer === "openfreemap" ? OPENFREEMAP_STYLE_URL : buildEsriStyle();
        map.setStyle(typeof style === "string" ? style : structuredClone(style));
    }, [mapBaseLayer]);

    // setStyle() wipes custom sources, so this also restores overlays after a switch.
    useEffect(() => {
        const map = mapRef.current;
        if (!map || !styleReady) return;

        // Below any GeoJSON callers added (tracks, airspace, mission), else below the first
        // symbol layer so labels stay on top.
        const firstGeoJsonId = map.getStyle().layers.find((l) => {
            const src = (l as {source?: string}).source;
            return src && (map.getSource(src) as {type?: string} | undefined)?.type === "geojson";
        })?.id;
        const firstSymbolId =
            mapBaseLayer === "openfreemap"
                ? map.getStyle().layers.find((l) => l.type === "symbol")?.id
                : undefined;
        const insertBefore = firstGeoJsonId ?? firstSymbolId;

        for (const key of Object.keys(REGIONAL_CONFIGS) as RegionalKey[]) {
            const {sourceId, layerId, source} = REGIONAL_CONFIGS[key];
            const enabled = mapRegionalLayers[key];

            if (enabled) {
                if (!map.getSource(sourceId)) {
                    map.addSource(sourceId, source);
                    map.addLayer(
                        {id: layerId, type: "raster", source: sourceId, paint: {"raster-fade-duration": 0}},
                        insertBefore,
                    );
                }
            } else {
                if (map.getLayer(layerId)) map.removeLayer(layerId);
                if (map.getSource(sourceId)) map.removeSource(sourceId);
            }
        }
    }, [styleReady, mapRegionalLayers, mapBaseLayer]);

    return {containerRef, mapRef, styleReady};
}
