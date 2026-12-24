"use client";

import {
  startTransition,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  RestaurantFilters,
  type FilterState,
  type ScopeTab,
} from "@/components/restaurant-filters";
import { RestaurantDetail } from "@/components/restaurant-detail";
import { RestaurantList } from "@/components/restaurant-list";
import { RestaurantMap, type MapBounds } from "@/components/restaurant-map";
import { Check, Dices, Heart, Link2, RotateCcw } from "lucide-react";
import { Button, EmptyState, PageHeader, SegmentedControl } from "@/components/ds";
import {
  collectionSourceLabel,
  expandRegionRows,
  filterRestaurants,
  isOpenAt,
  mergeRegionDetails,
  officeAliases,
  OFFICE_REGION,
  presentGroups,
  seoulMinutes,
  seoulWeekday,
  tagOptions,
  themeOptions,
  type GeoPoint,
  type RegionDetailFile,
  type RegionIndex,
  type RegionListFile,
  type Restaurant,
  type RestaurantCatalog,
  type Weekday,
} from "@/lib/catalog";
import {
  EMPTY_FILTERS,
  explorerShareUrl,
  parseExplorerSearch,
  readStoredExplorer,
  serializeExplorerSearch,
  writeStoredExplorer,
  type ExplorerState,
} from "@/lib/filter-url";
import { sampleRestaurants, slackVoteText } from "@/lib/pick-lunch";
import {
  getVisitMarks,
  recordedSlugSet,
  setVisitMark,
  type VisitMark,
} from "@/lib/visitor-store";
import { getWishlist, toggleWishlist } from "@/lib/wishlist-store";
import { fetchWeather } from "@/lib/weather";

const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH ?? "";

type Props = {
  catalog: RestaurantCatalog;
  regions: RegionIndex;
};

type RegionState =
  /** `complete` is false while only the slim list rows are loaded. */
  | { status: "ready"; restaurants: Restaurant[]; complete?: boolean }
  | { status: "loading" }
  | { status: "error"; message: string };

type SeoulClock = { minutes: number; weekday: Weekday } | null;

function useSeoulClock(): SeoulClock {
  const [clock, setClock] = useState<SeoulClock>(null);
  useEffect(() => {
    const tick = () => {
      const d = new Date();
      setClock({ minutes: seoulMinutes(d), weekday: seoulWeekday(d) });
    };
    tick();
    const id = window.setInterval(tick, 60_000);
    return () => window.clearInterval(id);
  }, []);
  return clock;
}

/** Run after the browser has painted and gone idle, so background work does not delay the first list. */
function whenIdle(fn: () => void): void {
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(fn, { timeout: 2000 });
  } else {
    window.setTimeout(fn, 300);
  }
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}

function useRegion(region: string, office: Restaurant[]): RegionState & { retry: () => void } {
  const [loaded, setLoaded] = useState<Record<string, RegionState>>({});
  const [retryKey, setRetryKey] = useState(0);
  useEffect(() => {
    if (region === OFFICE_REGION) return;
    const current = loaded[region];
    if (current?.status === "ready" && current.complete) return;
    let cancelled = false;
    const listUrl = `${BASE_PATH}/region-data/${region}.list.json`;
    const detailUrl = `${BASE_PATH}/region-data/${region}.detail.json`;
    // Legacy summaries lack prices. Fall back directly to the full catalog.
    const fullUrl = `${BASE_PATH}/regions/${region}.json`;
    type Legacy = { restaurants: Restaurant[] };
    const ready = (restaurants: Restaurant[], complete: boolean) =>
      setLoaded((prev) => ({ ...prev, [region]: { status: "ready", restaurants, complete } }));

    /** Second stage, once the page is idle: menu, notes, address and the other fields the list leaves out. */
    const completeLater = (rows: Restaurant[]) =>
      whenIdle(() => {
        if (cancelled) return;
        fetchJson<RegionDetailFile>(detailUrl)
          .then((detail) => mergeRegionDetails(rows, detail))
          .catch(() => fetchJson<Legacy>(fullUrl).then((full) => full.restaurants))
          .then((full) => {
            if (cancelled) return;
            // Not urgent: typing or tapping during the swap should win.
            startTransition(() => ready(full, true));
          })
          .catch(() => {
            /* The list still supports budget filters and price sorting. */
          });
      });

    if (current?.status === "ready") {
      // Came back to a region whose second stage was interrupted.
      completeLater(current.restaurants);
      return () => {
        cancelled = true;
      };
    }

    setLoaded((prev) => ({ ...prev, [region]: { status: "loading" } }));
    fetchJson<RegionListFile>(listUrl)
      .then(expandRegionRows)
      .then(
        (rows) => {
          if (cancelled) return;
          ready(rows, false);
          completeLater(rows);
        },
        // Also used by next dev before region assets have been generated.
        () =>
          fetchJson<Legacy>(fullUrl).then((full) => {
            if (!cancelled) ready(full.restaurants, true);
          }),
      )
      .catch((e: Error) => {
        if (cancelled) return;
        setLoaded((prev) => ({ ...prev, [region]: { status: "error", message: e.message } }));
      });
    return () => {
      cancelled = true;
    };
    // retryKey forces refetch after clearing an error entry
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [region, retryKey]);
  const retry = () => {
    setLoaded((prev) => {
      const next = { ...prev };
      delete next[region];
      return next;
    });
    setRetryKey((n) => n + 1);
  };
  if (region === OFFICE_REGION) return { status: "ready", restaurants: office, retry };
  return { ...(loaded[region] ?? { status: "loading" }), retry };
}

function useIsLg(): boolean {
  // Read the real width on the first client render so desktop does not build the mobile layout first.
  // Safe for hydration: nothing that depends on this renders until `hydrated` is set.
  const [lg, setLg] = useState(
    () => typeof window !== "undefined" && window.matchMedia("(min-width: 1024px)").matches,
  );
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const apply = () => setLg(mq.matches);
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, []);
  return lg;
}

/** Same function identity on every render, always calling the latest handler: keeps memoized rows from re-rendering. */
function useStableCallback<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const ref = useRef(fn);
  ref.current = fn;
  return useCallback((...args: A) => ref.current(...args), []);
}

function inBounds(r: Restaurant, b: MapBounds | null): boolean {
  if (!b || !r.location) return true;
  const { lat, lng } = r.location;
  return lat >= b.south && lat <= b.north && lng >= b.west && lng <= b.east;
}

function mergeExplorer(base: ExplorerState, patch: Partial<ExplorerState>): ExplorerState {
  return {
    region: patch.region ?? base.region,
    view: patch.view ?? base.view,
    filters: patch.filters ? { ...EMPTY_FILTERS, ...patch.filters } : base.filters,
    place: patch.place !== undefined ? patch.place : base.place,
    map: patch.map !== undefined ? patch.map : base.map,
  };
}

export function LunchExplorer({ catalog, regions }: Props) {
  const [region, setRegion] = useState<string>(OFFICE_REGION);
  const [filters, setFilters] = useState<FilterState>(EMPTY_FILTERS);
  const [view, setView] = useState<"list" | "map">("list");
  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);
  const [detailSlug, setDetailSlug] = useState<string | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [copied, setCopied] = useState(false);
  const [voteCopied, setVoteCopied] = useState(false);
  const [picks, setPicks] = useState<Restaurant[]>([]);
  const [pickHint, setPickHint] = useState<string | null>(null);
  const [visits, setVisits] = useState<Record<string, VisitMark>>({});
  const [wishlist, setWishlist] = useState<string[]>([]);
  const [viewer, setViewer] = useState<GeoPoint | null>(null);
  const [geoError, setGeoError] = useState<string | null>(null);
  const [weatherRainy, setWeatherRainy] = useState(false);
  const [mapBounds, setMapBounds] = useState<MapBounds | null>(null);
  const [mapCenter, setMapCenter] = useState<{ lat: number; lng: number; z: number } | null>(null);
  const [sheetOpen, setSheetOpen] = useState(true);
  const skipUrlWrite = useRef(true);
  const detailHistory = useRef(false);
  const closingDetail = useRef(false);
  const pushNav = useRef(false);
  const mapPanelRef = useRef<HTMLDivElement>(null);
  const [mapViewportCount, setMapViewportCount] = useState<number | null>(null);
  const deferred = useDeferredValue(filters);
  const clock = useSeoulClock();
  const now = clock?.minutes ?? null;
  const weekday = clock?.weekday ?? null;
  const isOffice = region === OFFICE_REGION;
  const scope: ScopeTab = isOffice ? "office" : "nationwide";
  const defaultProvince = regions.regions[0]?.id ?? OFFICE_REGION;
  const aliases = useMemo(() => officeAliases(catalog.restaurants), [catalog.restaurants]);

  const knownRegions = useMemo(
    () => new Set([OFFICE_REGION, ...regions.regions.map((r) => r.id)]),
    [regions],
  );

  useEffect(() => {
    const fromUrl = parseExplorerSearch(window.location.search);
    const hasUrl = Object.keys(fromUrl).length > 0;
    const fromStore = hasUrl ? null : readStoredExplorer();
    const patch = hasUrl ? fromUrl : (fromStore ?? {});
    if (patch.region && !knownRegions.has(patch.region)) delete patch.region;
    if (patch.region) setRegion(patch.region);
    if (patch.view) setView(patch.view);
    if (patch.filters) {
      const next = { ...EMPTY_FILTERS, ...patch.filters };
      const regionId = patch.region ?? OFFICE_REGION;
      if (regionId !== OFFICE_REGION) {
        next.near = false;
        if (next.sort === "distance") next.sort = "reviews";
      }
      setFilters(next);
    }
    if (patch.place) {
      const slug = (patch.region ?? OFFICE_REGION) === OFFICE_REGION
        ? aliases.get(patch.place) ?? patch.place : patch.place;
      setSelectedSlug(slug);
      setDetailSlug(slug);
    }
    if (patch.map) setMapCenter(patch.map);
    setVisits(getVisitMarks(aliases));
    setWishlist(getWishlist(aliases));
    setHydrated(true);
    queueMicrotask(() => {
      skipUrlWrite.current = false;
    });
  }, [knownRegions, aliases]);

  useEffect(() => {
    if (!isOffice || !catalog.office) {
      setWeatherRainy(false);
      return;
    }
    let cancelled = false;
    fetchWeather(catalog.office)
      .then((w) => {
        if (!cancelled && w) setWeatherRainy(w.isRainy);
      })
      .catch(() => {
        /* B21: network failures stay silent */
      });
    return () => {
      cancelled = true;
    };
  }, [catalog.office, isOffice]);

  useEffect(() => {
    if (filters.sort !== "nearby" || isOffice) return;
    if (viewer) return;
    if (!navigator.geolocation) {
      setGeoError("이 브라우저에서는 위치를 쓸 수 없습니다.");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setViewer({ lat: pos.coords.latitude, lng: pos.coords.longitude });
        setGeoError(null);
      },
      () => setGeoError("위치 권한이 없어 내 주변 정렬을 쓸 수 없습니다."),
      { enableHighAccuracy: false, timeout: 10_000 },
    );
  }, [filters.sort, isOffice, viewer]);

  const explorerState: ExplorerState = useMemo(
    () => ({
      region,
      view,
      filters,
      place: detailSlug ?? selectedSlug,
      map: view === "map" ? mapCenter : null,
    }),
    [region, view, filters, detailSlug, selectedSlug, mapCenter],
  );

  useEffect(() => {
    if (!hydrated || skipUrlWrite.current) return;
    const qs = serializeExplorerSearch(explorerState);
    const next = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
    const cur = `${window.location.pathname}${window.location.search}`;
    if (next !== cur) {
      if (pushNav.current) {
        window.history.pushState(null, "", next);
        pushNav.current = false;
      } else {
        window.history.replaceState(null, "", next);
      }
    } else {
      pushNav.current = false;
    }
    writeStoredExplorer(explorerState);
  }, [explorerState, hydrated]);

  // Clear picks when the filter result set changes (B11).
  useEffect(() => {
    setPicks([]);
  }, [deferred, region]);

  useEffect(() => {
    if (view !== "map") setMapViewportCount(null);
  }, [view]);

  useEffect(() => {
    const onPop = () => {
      // Detail drawer pushed its own history entry — close it and stop.
      if (detailHistory.current) {
        detailHistory.current = false;
        closingDetail.current = false;
        setDetailSlug(null);
        return;
      }
      const patch = parseExplorerSearch(window.location.search);
      const next = mergeExplorer(
        { region: OFFICE_REGION, view: "list", filters: EMPTY_FILTERS },
        patch,
      );
      if (!knownRegions.has(next.region)) next.region = OFFICE_REGION;
      skipUrlWrite.current = true;
      setRegion(next.region);
      setView(next.view);
      setFilters(next.filters);
      setSelectedSlug(next.place && next.region === OFFICE_REGION
        ? aliases.get(next.place) ?? next.place : next.place ?? null);
      // Never reopen the drawer from place= on browser back/forward.
      setDetailSlug(null);
      queueMicrotask(() => {
        skipUrlWrite.current = false;
      });
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [knownRegions, aliases]);

  const state = useRegion(region, catalog.restaurants);
  const isLg = useIsLg();
  const source = useMemo(() => (state.status === "ready" ? state.restaurants : []), [state]);
  const regionInfo = regions.regions.find((r) => r.id === region);
  const recorded = useMemo(() => recordedSlugSet(visits), [visits]);

  // Scroll map into view once the region data (and map panel) are ready (B14).
  useEffect(() => {
    if (!hydrated || view !== "map") return;
    if (state.status !== "ready") return;
    const scroll = () => mapPanelRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
    queueMicrotask(scroll);
    const t = window.setTimeout(scroll, 100);
    return () => window.clearTimeout(t);
  }, [hydrated, view, region, state.status]);

  const facets = useMemo(
    () => ({
      categories: presentGroups(source),
      tags: tagOptions(source).map(({ value, label }) => ({ value, label })),
      themes: themeOptions(source),
    }),
    [source],
  );

  // Drop filter values that do not exist in the current region (B17).
  // Wait for hydrate so we do not validate a restored 시·군·구 against the default office region (N1).
  useEffect(() => {
    if (!hydrated) return;
    if (state.status !== "ready") return;
    setFilters((prev) => {
      let next = prev;
      const cats = new Set(facets.categories);
      if (prev.category !== "all" && !cats.has(prev.category)) next = { ...next, category: "all" };
      const tags = new Set(facets.tags.map((t) => t.value));
      if (prev.tag !== "all" && !tags.has(prev.tag)) next = { ...next, tag: "all" };
      const themes = new Set(facets.themes.map((t) => t.value));
      if (prev.theme !== "all" && !themes.has(prev.theme)) next = { ...next, theme: "all" };
      // Districts only exist on nationwide regions; never clear using office facets.
      if (!isOffice && regionInfo) {
        const districts = new Set(regionInfo.districts.map((d) => d.name));
        if (prev.district !== "all" && !districts.has(prev.district)) {
          next = { ...next, district: "all" };
        }
      }
      return next === prev ? prev : next;
    });
  }, [hydrated, state.status, facets, regionInfo, isOffice]);

  const sort =
    !isOffice && deferred.sort === "distance"
      ? "reviews"
      : isOffice && deferred.sort === "nearby"
        ? "distance"
        : deferred.sort;

  const wishlistSet = useMemo(() => new Set(wishlist), [wishlist]);
  const restaurants = useMemo(
    () =>
      filterRestaurants(source, {
        q: deferred.q,
        category: deferred.category,
        tag: deferred.tag,
        theme: deferred.theme,
        district: isOffice ? "all" : deferred.district,
        near: isOffice && deferred.near,
        budget: deferred.budget ?? undefined,
        noBreak: deferred.noBreak,
        openAt: deferred.openNow ? now : null,
        weekday,
        unvisitedOnly: deferred.unvisitedOnly,
        recordedSlugs: recorded,
        wishlistOnly: deferred.wishlistOnly,
        wishlistSlugs: wishlistSet,
        viewer: sort === "nearby" ? viewer : null,
        sort,
      }),
    [source, deferred, now, weekday, isOffice, recorded, wishlistSet, viewer, sort],
  );

  /** Map-side list shows all filter matches. Viewport count stays on the map chip. */
  const listRestaurants = restaurants;
  // Prefer the map's own visible-in-bounds count (office radius clip) over raw filter matches (B5).
  const viewportCount =
    view === "map" && mapViewportCount != null
      ? mapViewportCount
      : view === "map" && mapBounds
        ? restaurants.filter((r) => inBounds(r, mapBounds)).length
        : restaurants.length;

  const hoursFilterOn = (deferred.openNow && now !== null) || deferred.noBreak;
  const openNowSkipped = useMemo(() => {
    if (!hoursFilterOn) return 0;
    return source.filter((r) => !r.hours).length;
  }, [source, hoursFilterOn]);

  const updatedAt = isOffice ? catalog.updatedAt : regions.updatedAt;
  const stamp = useMemo(() => {
    const when = new Date(updatedAt);
    return Number.isNaN(when.getTime())
      ? updatedAt
      : when.toLocaleString("ko-KR", { timeZone: "Asia/Seoul" });
  }, [updatedAt]);

  const sourceLabel = useMemo(() => {
    if (isOffice) {
      return catalog.source === "sample" ? "샘플 데이터" : "팀 공유 목록";
    }
    return collectionSourceLabel(source);
  }, [isOffice, catalog.source, source]);

  const updateFilters = (next: FilterState) => {
    setPickHint(null);
    setFilters(next);
  };
  const reset = () => {
    setPickHint(null);
    setFilters(EMPTY_FILTERS);
  };
  const changeRegion = (next: string) => {
    pushNav.current = true;
    setRegion(next);
    setFilters(EMPTY_FILTERS);
    setSelectedSlug(null);
    setDetailSlug(null);
    setPicks([]);
    setPickHint(null);
    setMapBounds(null);
    setMapCenter(null);
  };
  const changeScope = (next: ScopeTab) => {
    if (next === "office") changeRegion(OFFICE_REGION);
    else if (isOffice) changeRegion(defaultProvince);
  };
  const changeView = (next: "list" | "map") => {
    pushNav.current = true;
    setView(next);
  };
  const selectPlace = (slug: string) => {
    setSelectedSlug((prev) => {
      const next = prev === slug ? null : slug;
      if (next && view === "map" && !isLg) {
        queueMicrotask(() =>
          mapPanelRef.current?.scrollIntoView({ block: "start", behavior: "smooth" }),
        );
      }
      return next;
    });
  };
  const openDetail = (slug: string) => {
    setSelectedSlug(slug);
    setDetailSlug(slug);
    if (!detailHistory.current) {
      window.history.pushState({ detail: slug }, "");
      detailHistory.current = true;
    }
  };
  const closeDetail = () => {
    if (closingDetail.current) return;
    if (detailHistory.current) {
      // Leave the flag set so popstate closes the drawer (B1).
      closingDetail.current = true;
      window.history.back();
      return;
    }
    setDetailSlug(null);
  };

  const copyLink = async () => {
    const url = explorerShareUrl(explorerState);
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      window.prompt("이 링크를 복사해 공유하세요", url);
    }
  };

  const rollPool =
    view === "map" && mapBounds
      ? restaurants.filter((r) => inBounds(r, mapBounds))
      : restaurants;
  const rollPoolOrAll = (rollPool.length ? rollPool : restaurants).filter((r) => !r.availability);
  const openAwarePool = () => {
    if (now == null || !weekday) return rollPoolOrAll;
    const open = rollPoolOrAll.filter((r) => r.hours && isOpenAt(r.hours, now, weekday));
    if (open.length) return open;
    // Prefer unknown hours over known-closed; never fall back to closed places (B11).
    const unknown = rollPoolOrAll.filter((r) => !r.hours);
    return unknown.length ? unknown : open;
  };
  const rollPicks = () => {
    const pool = openAwarePool();
    if (!pool.length) {
      setPicks([]);
      setPickHint("지금 영업 중인 곳이 없어요.");
      return;
    }
    setPickHint(null);
    setPicks(sampleRestaurants(pool, 3));
  };

  const copyVote = async () => {
    const pool = openAwarePool();
    const text = slackVoteText(picks.length ? picks : sampleRestaurants(pool, 3));
    if (!picks.length) setPicks(sampleRestaurants(pool, 3));
    try {
      await navigator.clipboard.writeText(text);
      setVoteCopied(true);
      window.setTimeout(() => setVoteCopied(false), 2000);
    } catch {
      window.prompt("투표 문구를 복사하세요", text);
    }
  };

  const markVisit = (slug: string, mark: VisitMark | null) => {
    setVisits(setVisitMark(slug, mark, aliases));
  };

  const provinceOptions = regions.regions.map((r) => ({
    value: r.id,
    label: `${r.label} (${r.count.toLocaleString("ko-KR")})`,
  }));
  const districtOptions = regionInfo
    ? [
        { value: "all", label: "전체" },
        ...regionInfo.districts.map((d) => ({ value: d.name, label: `${d.name} (${d.count})` })),
      ]
    : [];

  const detail = useMemo(() => {
    if (!detailSlug) return null;
    return restaurants.find((r) => r.slug === detailSlug) ?? source.find((r) => r.slug === detailSlug) ?? null;
  }, [detailSlug, restaurants, source]);

  useEffect(() => {
    if (selectedSlug && !restaurants.some((r) => r.slug === selectedSlug)) {
      setSelectedSlug(null);
    }
  }, [restaurants, selectedSlug]);

  const onListReset = useStableCallback(reset);
  const onListSelect = useStableCallback(selectPlace);
  const onListOpenDetail = useStableCallback(openDetail);

  if (!hydrated) {
    return (
      <main className="mx-auto flex w-full max-w-content flex-col gap-stack-xxxl px-inline-lg py-stack-xxl sm:px-inline-xxl">
        <PageHeader title="점심맛집" description="불러오는 중…" meta={[]} />
      </main>
    );
  }

  const listBlock = (
    <RestaurantList
      restaurants={listRestaurants}
      now={now}
      weekday={weekday}
      onReset={onListReset}
      nearby={isOffice}
      selectedSlug={selectedSlug}
      onSelect={onListSelect}
      onOpenDetail={onListOpenDetail}
      scrollOnSelect={view === "list"}
      showNew={isOffice}
      compact={view === "map"}
      cardsOnly={view === "map"}
      wishlist={wishlistSet}
      visits={visits}
      desktop={isLg}
      className={view === "map" ? "min-w-0 lg:max-h-[calc(100dvh-12rem)]" : undefined}
    />
  );

  return (
    <main className="mx-auto flex w-full max-w-content flex-col gap-stack-xxxl px-inline-lg py-stack-xxl sm:px-inline-xxl">
      <PageHeader
        title="점심맛집"
        description={
          isOffice
            ? "회사 근처 점심 맛집을 종류·거리·영업시간·가격으로 골라 보세요."
            : "지역별 저장 맛집 지도에서 목록·거리·평판으로 골라 보세요."
        }
        meta={[
          {
            label: "표시",
            value:
              view === "map" && mapBounds && viewportCount !== restaurants.length
                ? `${restaurants.length.toLocaleString("ko-KR")}곳 · 지도 ${viewportCount.toLocaleString("ko-KR")}`
                : `${restaurants.length.toLocaleString("ko-KR")} / ${source.length.toLocaleString("ko-KR")}곳`,
          },
          { label: "출처", value: sourceLabel },
          { label: "갱신", value: stamp },
        ]}
      />

      {weatherRainy && isOffice ? (
        <p className="rounded-sm bg-surface-subtle px-inline-lg py-stack-sm text-text-secondary typography-body-sm-regular">
          오늘 비 소식이 있어요. 필터에서 「비 오는 날 추천」을 눌러 보세요.
        </p>
      ) : null}

      <div className="flex flex-col gap-stack-md">
        <RestaurantFilters
          value={filters}
          scope={scope}
          onScopeChange={changeScope}
          region={region}
          provinces={provinceOptions}
          districts={districtOptions}
          onRegionChange={changeRegion}
          nearby={isOffice}
          categories={facets.categories}
          tags={facets.tags}
          themes={facets.themes}
          clockReady={clock !== null}
          weatherRainy={weatherRainy && isOffice}
          onChange={updateFilters}
          actions={
            <>
              <SegmentedControl
                label="보기 방식"
                value={view}
                options={[
                  { value: "list", label: "목록" },
                  { value: "map", label: "지도" },
                ]}
                onChange={changeView}
              />
              <Button size="md" onClick={rollPicks} disabled={rollPool.length === 0}>
                <Dices aria-hidden className="size-size-icon-sm" />
                오늘 뭐 먹지
              </Button>
              <Button
                size="md"
                onClick={() => {
                  if (!selectedSlug) return;
                  setWishlist(toggleWishlist(selectedSlug, aliases));
                }}
                disabled={!selectedSlug}
                aria-label="내 리스트에 담기"
              >
                <Heart aria-hidden className="size-size-icon-sm" />
                {selectedSlug && wishlist.includes(selectedSlug) ? "담김" : "담기"}
                {wishlist.length ? ` (${wishlist.length})` : ""}
              </Button>
              <Button size="md" onClick={copyLink} aria-label="필터 링크 복사">
                {copied ? (
                  <Check aria-hidden className="size-size-icon-sm" />
                ) : (
                  <Link2 aria-hidden className="size-size-icon-sm" />
                )}
                {copied ? "복사됨" : "링크"}
              </Button>
              <Button size="md" onClick={reset}>
                <RotateCcw aria-hidden className="size-size-icon-sm" />
                초기화
              </Button>
            </>
          }
        />

        {geoError && filters.sort === "nearby" ? (
          <p className="text-text-secondary typography-body-sm-regular">{geoError}</p>
        ) : null}

        {pickHint ? (
          <p className="text-text-secondary typography-body-sm-regular">{pickHint}</p>
        ) : null}

        {picks.length ? (
          <div className="flex flex-col gap-stack-sm rounded-sm border border-border-default bg-surface-default px-inline-lg py-stack-md">
            <div className="flex flex-wrap items-center justify-between gap-group-sm">
              <h2 className="text-text-primary typography-headline-sm">
                오늘 뭐 먹지
                {view === "map" ? " · 지도에 보이는 곳" : ""}
              </h2>
              <div className="flex gap-group-sm">
                <Button size="md" onClick={rollPicks}>
                  다시 뽑기
                </Button>
                <Button size="md" variant="primary" onClick={copyVote}>
                  {voteCopied ? "투표 문구 복사됨" : "Slack 투표 문구 복사"}
                </Button>
                <Button size="md" onClick={() => setPicks([])} aria-label="추천 닫기">
                  닫기
                </Button>
              </div>
            </div>
            <ol className="flex flex-col gap-group-xs text-text-secondary typography-body-md-regular">
              {picks.map((r, i) => (
                <li key={r.slug}>
                  <button
                    type="button"
                    className="text-left hover:text-text-primary"
                    onClick={() => {
                      selectPlace(r.slug);
                      openDetail(r.slug);
                    }}
                  >
                    {i + 1}. {r.name}
                    {r.category ? ` · ${r.category}` : ""}
                  </button>
                </li>
              ))}
            </ol>
          </div>
        ) : null}

        {hoursFilterOn && openNowSkipped > 0 ? (
          <p className="text-text-secondary typography-body-sm-regular">
            영업시간이 없어 {openNowSkipped.toLocaleString("ko-KR")}곳은 목록에서 뺐습니다.
          </p>
        ) : null}

        {state.status === "loading" ? (
          <p className="py-stack-xl text-center text-text-tertiary typography-body-md-regular">
            {regionInfo?.label ?? ""} 맛집을 불러오는 중…
          </p>
        ) : state.status === "error" ? (
          <EmptyState
            type="error"
            title="지역 데이터를 불러오지 못했습니다."
            description={state.message}
            action={
              <Button size="md" onClick={state.retry}>
                <RotateCcw aria-hidden className="size-size-icon-sm" />
                다시 시도
              </Button>
            }
          />
        ) : view === "map" ? (
          <>
            {isLg ? (
              <div
                ref={mapPanelRef}
                className="grid gap-group-lg grid-cols-[minmax(320px,400px)_minmax(0,1fr)]"
              >
                <div className="min-h-0 min-w-0 overflow-hidden">{listBlock}</div>
                <div className="sticky top-4 min-w-0 self-start">
                  <RestaurantMap
                    restaurants={restaurants}
                    office={isOffice ? catalog.office : undefined}
                    now={now}
                    weekday={weekday}
                    selectedSlug={selectedSlug}
                    onSelect={selectPlace}
                    onOpenDetail={openDetail}
                    initialCenter={mapCenter}
                    pinMode={isOffice ? "hours" : "category"}
                    heightClass="h-[calc(100dvh-8rem)]"
                    onBoundsChange={(b, z, n) => {
                      setMapBounds((prev) =>
                        prev &&
                        Math.abs(prev.south - b.south) < 1e-7 &&
                        Math.abs(prev.north - b.north) < 1e-7 &&
                        Math.abs(prev.west - b.west) < 1e-7 &&
                        Math.abs(prev.east - b.east) < 1e-7
                          ? prev
                          : b,
                      );
                      setMapViewportCount((prev) => (prev === n ? prev : n));
                      const next = {
                        lat: (b.south + b.north) / 2,
                        lng: (b.west + b.east) / 2,
                        z,
                      };
                      setMapCenter((prev) =>
                        prev &&
                        Math.abs(prev.lat - next.lat) < 1e-7 &&
                        Math.abs(prev.lng - next.lng) < 1e-7 &&
                        prev.z === next.z
                          ? prev
                          : next,
                      );
                    }}
                  />
                </div>
              </div>
            ) : (
              <div ref={mapPanelRef} className="relative">
                <RestaurantMap
                  restaurants={restaurants}
                  office={isOffice ? catalog.office : undefined}
                  now={now}
                  weekday={weekday}
                  selectedSlug={selectedSlug}
                  onSelect={selectPlace}
                  onOpenDetail={openDetail}
                  initialCenter={mapCenter}
                  pinMode={isOffice ? "hours" : "category"}
                  heightClass="h-[max(320px,min(52dvh,420px))]"
                  onBoundsChange={(b, z, n) => {
                    setMapBounds((prev) =>
                      prev &&
                      Math.abs(prev.south - b.south) < 1e-7 &&
                      Math.abs(prev.north - b.north) < 1e-7 &&
                      Math.abs(prev.west - b.west) < 1e-7 &&
                      Math.abs(prev.east - b.east) < 1e-7
                        ? prev
                        : b,
                    );
                    setMapViewportCount((prev) => (prev === n ? prev : n));
                    const next = {
                      lat: (b.south + b.north) / 2,
                      lng: (b.west + b.east) / 2,
                      z,
                    };
                    setMapCenter((prev) =>
                      prev &&
                      Math.abs(prev.lat - next.lat) < 1e-7 &&
                      Math.abs(prev.lng - next.lng) < 1e-7 &&
                      prev.z === next.z
                        ? prev
                        : next,
                    );
                  }}
                />
                <div className="mt-stack-sm">
                  <button
                    type="button"
                    className="mb-stack-sm w-full rounded-sm border border-border-default bg-surface-default px-inline-lg py-stack-sm text-text-secondary typography-body-sm-medium"
                    onClick={() => setSheetOpen((v) => !v)}
                  >
                    {sheetOpen
                      ? `목록 접기 · ${restaurants.length.toLocaleString("ko-KR")}곳`
                      : `목록 펼치기 · ${restaurants.length.toLocaleString("ko-KR")}곳`}
                  </button>
                  {sheetOpen ? listBlock : null}
                </div>
              </div>
            )}
          </>
        ) : (
          listBlock
        )}

        {deferred !== filters ? (
          <p className="text-center text-text-tertiary typography-caption">필터 적용 중…</p>
        ) : null}
      </div>

      {detail ? (
        <RestaurantDetail
          restaurant={detail}
          now={now}
          weekday={weekday}
          nearby={isOffice}
          visitMark={visits[detail.slug] ?? null}
          onVisitMark={(mark) => markVisit(detail.slug, mark)}
          onClose={closeDetail}
        />
      ) : null}
    </main>
  );
}
