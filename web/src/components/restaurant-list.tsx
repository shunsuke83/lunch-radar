"use client";

import { Heart, Star } from "lucide-react";
import { memo, useEffect, useState, type ReactNode } from "react";
import { Badge, Button, EmptyState, LinkButton, Tag } from "@/components/ds";
import {
  closedDaysLabel,
  displayTags,
  displayWalkMinutes,
  hoursForDay,
  hoursText,
  isMultiListed,
  isRecentlyAdded,
  mapLinks,
  needsHoursCheck,
  openStatus,
  publicMenu,
  publicNotes,
  type OpenKind,
  type Restaurant,
  type Weekday,
} from "@/lib/catalog";
import type { VisitMark } from "@/lib/visitor-store";
import { cn } from "@/lib/utils";

type Props = {
  restaurants: Restaurant[];
  /** Minutes since midnight in Seoul; null until the client clock is known. */
  now?: number | null;
  weekday?: Weekday | null;
  loading?: boolean;
  error?: string | null;
  onReset?: () => void;
  /** False outside the office area: the 도보 column shows the 시·군·구 instead. */
  nearby?: boolean;
  selectedSlug?: string | null;
  onSelect?: (slug: string) => void;
  /** Open the detail drawer (map mode should not open it on every select). */
  onOpenDetail?: (slug: string) => void;
  /** Scroll the selected row into view (disable on map view). */
  scrollOnSelect?: boolean;
  /** Show 「새로 추가」 badges (office only). */
  showNew?: boolean;
  className?: string;
  compact?: boolean;
  /** Map sidebar: card rows only (no wide desktop table). */
  cardsOnly?: boolean;
  wishlist?: ReadonlySet<string>;
  visits?: Readonly<Record<string, VisitMark>>;
  /**
   * Viewport is lg or wider. When given, only the layout that is actually visible is rendered
   * (table on desktop, cards on mobile) instead of both with one hidden by CSS.
   */
  desktop?: boolean;
};

const PAGE_SIZE = 100;

const won = (n: number) => `${n.toLocaleString("ko-KR")}원`;

const COLUMNS = "lg:grid-cols-[minmax(0,1fr)_80px_184px_128px_112px_96px_168px]";
const HEADS: { label: string; align?: "right" }[] = [
  { label: "가게" },
  { label: "도보" },
  { label: "영업시간" },
  { label: "가격" },
  { label: "카카오 평점" },
  { label: "네이버 리뷰", align: "right" },
  { label: "지도", align: "right" },
];

function badgeFor(kind: OpenKind): "success" | "warning" | "disabled" | "default" {
  if (kind === "open") return "success";
  if (kind === "closingSoon" || kind === "break") return "warning";
  if (kind === "closed") return "disabled";
  return "default";
}

/** Table cell; below lg it stacks with its column label. */
function Cell({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-group-xxs lg:px-inline-md lg:py-stack-md", className)}>
      <span className="text-text-tertiary typography-body-sm-regular lg:hidden">{label}</span>
      {children}
    </div>
  );
}

const muted = <span className="text-text-disabled typography-body-md-regular">–</span>;

export function NaverReviews({ r }: { r: Restaurant }) {
  if (!r.naverReviews) return muted;
  const text = (
    <span className="flex flex-col items-end gap-group-xxs">
      <span className="text-text-primary typography-body-md-medium">
        {r.naverReviews.toLocaleString("ko-KR")}
      </span>
      {r.naverScore ? (
        <span className="text-text-tertiary typography-body-sm-regular">★ {r.naverScore.toFixed(2)}</span>
      ) : null}
    </span>
  );
  return r.naver ? (
    <a
      href={r.naver.url}
      target="_blank"
      rel="noreferrer"
      className="w-fit rounded-xxs hover:bg-action-tertiary-subtle"
      aria-label={`네이버 리뷰 ${r.naverReviews}개`}
      onClick={(e) => e.stopPropagation()}
    >
      {text}
    </a>
  ) : (
    text
  );
}

export function RatingText({ r }: { r: Restaurant }) {
  if (r.rating?.source !== "kakao") return muted;
  const text = (
    <span className="inline-flex items-center gap-group-xxs">
      <Star aria-hidden className="size-size-icon-sm fill-icon-warning-default text-icon-warning-default" />
      <span className="text-text-primary typography-body-md-medium">{r.rating.score.toFixed(1)}</span>
      <span className="text-text-tertiary typography-body-sm-regular">
        ({r.rating.count.toLocaleString("ko-KR")})
      </span>
    </span>
  );
  return r.rating.url ? (
    <a
      href={r.rating.url}
      target="_blank"
      rel="noreferrer"
      className="w-fit rounded-xxs hover:bg-action-tertiary-subtle"
      aria-label={`카카오 평점 ${r.rating.score.toFixed(1)}, 리뷰 ${r.rating.count}개`}
      onClick={(e) => e.stopPropagation()}
    >
      {text}
    </a>
  ) : (
    text
  );
}

function ReputationLine({ r }: { r: Restaurant }) {
  const parts: string[] = [];
  if (r.rating?.source === "kakao") parts.push(`카카오 ★${r.rating.score.toFixed(1)}`);
  if (r.naverReviews) {
    parts.push(
      r.naverScore
        ? `네이버 ${r.naverReviews.toLocaleString("ko-KR")} · ★${r.naverScore.toFixed(2)}`
        : `네이버 ${r.naverReviews.toLocaleString("ko-KR")}`,
    );
  }
  if (!parts.length) return null;
  return <span className="text-text-tertiary typography-body-sm-regular">{parts.join(" · ")}</span>;
}

export function MapButtons({ r }: { r: Restaurant }) {
  const links = mapLinks(r);
  return (
    <span className="flex gap-group-sm" onClick={(e) => e.stopPropagation()}>
      <LinkButton href={links.naver} aria-label={`${r.name} 네이버지도`}>
        네이버
      </LinkButton>
      <LinkButton href={links.kakao} aria-label={`${r.name} 카카오맵`}>
        카카오
      </LinkButton>
    </span>
  );
}

function Shell({ children }: { children: ReactNode }) {
  return <div className="overflow-hidden rounded-sm bg-surface-default">{children}</div>;
}

function VisitBadges({ mark, wished }: { mark?: VisitMark | null; wished?: boolean }) {
  return (
    <>
      {wished ? (
        <Heart aria-label="담김" className="size-3.5 fill-icon-danger-default text-icon-danger-default" />
      ) : null}
      {mark === "visited" ? <Tag color="green" size="xsmall">가봤어요</Tag> : null}
      {mark === "dislike" ? <Tag color="gray" size="xsmall">별로</Tag> : null}
    </>
  );
}

type RowProps = {
  r: Restaurant;
  now: number | null;
  weekday: Weekday | null;
  nearby: boolean;
  selected: boolean;
  onSelect?: (slug: string) => void;
  onOpenDetail?: (slug: string) => void;
  showNew: boolean;
  wished?: boolean;
  visitMark?: VisitMark | null;
};

// Rows are memoized: selecting a place or pressing 「더 보기」 re-renders only the rows that changed.
const MobileCard = memo(function MobileCard({
  r,
  now,
  weekday,
  nearby,
  selected,
  onSelect,
  onOpenDetail,
  showNew,
  wished,
  visitMark,
}: RowProps) {
  const status = openStatus(r.hours, now, weekday);
  const walk = displayWalkMinutes(r);
  const place =
    nearby && walk !== undefined ? `도보 ${walk}분` : r.area || r.district || null;
  const menu = publicMenu(r);
  const dish = menu[0]
    ? menu[0].price !== undefined
      ? `${menu[0].name} ${won(menu[0].price)}`
      : menu[0].name
    : r.priceRange || null;

  return (
    <li id={`place-${r.slug}`}>
      <div
        role="button"
        tabIndex={0}
        onClick={() => onSelect?.(r.slug)}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onSelect?.(r.slug);
          }
        }}
        className={cn(
          "flex w-full min-w-0 cursor-pointer items-start justify-between gap-group-sm border-b border-border-default px-inline-lg py-stack-md text-left transition-colors last:border-b-0",
          selected ? "bg-surface-brand-subtle" : "hover:bg-surface-subtlest",
        )}
      >
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-group-sm gap-y-group-xxs">
            <h2 className="truncate text-text-primary typography-headline-sm">{r.name}</h2>
            <VisitBadges mark={visitMark} wished={wished} />
            {r.category ? <Tag color="brand" size="xsmall">{r.category}</Tag> : null}
            <Badge status={badgeFor(status.kind)}>{r.availability === "inactive" ? "폐업 기록" : status.label}</Badge>
            {status.lunchOk ? <Tag color="green" size="xsmall">점심</Tag> : null}
            {needsHoursCheck(r) ? <Badge status="warning">영업확인필요</Badge> : null}
            {showNew && isRecentlyAdded(r) ? <Tag color="brand" size="xsmall">새로 추가</Tag> : null}
            {isMultiListed(r) ? <Tag color="purple" size="xsmall">여러 목록</Tag> : null}
          </div>
          <p className="mt-group-xxs truncate text-text-secondary typography-body-sm-regular">
            {[place, dish].filter(Boolean).join(" · ") || "–"}
          </p>
          <div className="mt-group-xxs">
            <ReputationLine r={r} />
          </div>
          {onOpenDetail ? (
            <button
              type="button"
              className="mt-group-sm inline-flex min-h-11 min-w-11 items-center text-text-brand typography-body-sm-medium"
              onClick={(e) => {
                e.stopPropagation();
                onOpenDetail(r.slug);
              }}
            >
              자세히
            </button>
          ) : null}
        </div>
        <MapButtons r={r} />
      </div>
    </li>
  );
});

const TableRow = memo(function TableRow({
  r,
  now,
  weekday,
  nearby,
  selected,
  onSelect,
  onOpenDetail,
  showNew,
  wished,
  visitMark,
}: RowProps) {
  const status = openStatus(r.hours, now, weekday);
  const walk = displayWalkMinutes(r);
  return (
    <li
      id={`place-${r.slug}`}
      role="button"
      tabIndex={0}
      className={cn(
        "grid cursor-pointer grid-cols-2 gap-x-group-lg gap-y-group-md border-b border-border-default px-inline-lg py-stack-lg transition-colors last:border-b-0 lg:items-center lg:gap-0 lg:p-0",
        COLUMNS,
        selected ? "bg-surface-brand-subtle" : "hover:bg-surface-subtlest",
      )}
      onClick={() => onSelect?.(r.slug)}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect?.(r.slug);
        }
      }}
    >
      <div className="col-span-2 flex min-w-0 flex-col gap-group-xs lg:col-span-1 lg:px-inline-md lg:py-stack-md">
        <div className="flex flex-wrap items-center gap-x-group-sm gap-y-group-xxs">
          <h2 className="text-text-primary typography-headline-sm">{r.name}</h2>
          <VisitBadges mark={visitMark} wished={wished} />
          {r.category ? <Tag color="brand" size="xsmall">{r.category}</Tag> : null}
          {r.subcategory ? (
            <span className="text-text-tertiary typography-body-sm-regular">{r.subcategory}</span>
          ) : null}
          {status.lunchOk ? <Tag color="green" size="xsmall">점심</Tag> : null}
          {needsHoursCheck(r) ? <Badge status="warning">영업확인필요</Badge> : null}
          {showNew && isRecentlyAdded(r) ? <Tag color="brand" size="xsmall">새로 추가</Tag> : null}
          {isMultiListed(r) ? <Tag color="purple" size="xsmall">여러 목록</Tag> : null}
          {onOpenDetail ? (
            <button
              type="button"
              className="text-text-brand typography-body-sm-medium"
              onClick={(e) => {
                e.stopPropagation();
                onOpenDetail(r.slug);
              }}
            >
              자세히
            </button>
          ) : null}
        </div>
        {(() => {
          const menu = publicMenu(r);
          if (menu.length) {
            return (
              <ul className="flex flex-wrap gap-x-group-md gap-y-group-xxs text-text-secondary typography-body-sm-regular">
                {menu.slice(0, 2).map((m) => (
                  <li key={m.name}>
                    {m.name}
                    {m.price !== undefined ? (
                      <span className="text-text-tertiary"> {won(m.price)}</span>
                    ) : null}
                  </li>
                ))}
              </ul>
            );
          }
          const notes = publicNotes(r);
          return notes ? (
            <p className="line-clamp-1 text-text-secondary typography-body-sm-regular">{notes}</p>
          ) : null;
        })()}
        {(() => {
          const tags = displayTags(r);
          const collections = [...new Set(r.collections ?? [])];
          if (!tags.length && !collections.length) return null;
          return (
            <div className="flex flex-wrap gap-group-xs pt-stack-xxs">
              {collections.map((c) => (
                <Tag key={c} color="purple" size="xsmall">
                  {c}
                </Tag>
              ))}
              {tags.slice(0, 4).map((tag) => (
                <Tag key={tag} color="gray" size="xsmall">
                  {tag}
                </Tag>
              ))}
            </div>
          );
        })()}
      </div>

      <Cell label={nearby ? "도보" : "지역"}>
        {nearby && walk !== undefined ? (
          <>
            <span className="text-text-primary typography-body-md-medium">{walk}분</span>
            {r.walkMeters !== undefined ? (
              <span className="text-text-tertiary typography-body-sm-regular">{r.walkMeters}m</span>
            ) : null}
          </>
        ) : r.area ? (
          <span className="text-text-secondary typography-body-md-regular">{r.area}</span>
        ) : (
          muted
        )}
      </Cell>

      <Cell label="영업시간">
        {r.hours ? (
          <>
            <Badge status={badgeFor(status.kind)}>{status.label}</Badge>
            <span className="text-text-tertiary typography-body-sm-regular">{hoursText(hoursForDay(r.hours, weekday))}</span>
            {closedDaysLabel(r.hours.closedDays) ? (
              <span className="text-text-tertiary typography-body-sm-regular">
                {closedDaysLabel(r.hours.closedDays)}
              </span>
            ) : null}
          </>
        ) : (
          <Badge status="default">{r.availability === "inactive" ? "폐업 기록" : "시간 미확인"}</Badge>
        )}
      </Cell>

      <Cell label="가격">
        {r.priceRange ? (
          <span className="whitespace-nowrap text-text-secondary typography-body-md-regular">
            {r.priceRange}
          </span>
        ) : (
          muted
        )}
      </Cell>

      <Cell label="카카오 평점">
        <RatingText r={r} />
      </Cell>

      <Cell label="네이버 리뷰" className="lg:items-end">
        <NaverReviews r={r} />
      </Cell>

      <div className="col-span-2 flex lg:col-span-1 lg:justify-end lg:px-inline-md lg:py-stack-md">
        <MapButtons r={r} />
      </div>
    </li>
  );
});

export const RestaurantList = memo(function RestaurantList({
  restaurants,
  now = null,
  weekday = null,
  loading,
  error,
  onReset,
  nearby = true,
  selectedSlug,
  onSelect,
  onOpenDetail,
  scrollOnSelect = true,
  showNew = true,
  className,
  compact = false,
  cardsOnly = false,
  wishlist,
  visits,
  desktop,
}: Props) {
  const [page, setPage] = useState({ rows: restaurants, size: PAGE_SIZE });
  const limit = page.rows === restaurants ? page.size : PAGE_SIZE;
  const showMore = () => setPage({ rows: restaurants, size: limit + PAGE_SIZE });
  useEffect(() => {
    if (!scrollOnSelect || !selectedSlug) return;
    const el = document.getElementById(`place-${selectedSlug}`);
    el?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [selectedSlug, scrollOnSelect]);
  const heads = nearby ? HEADS : HEADS.map((h) => (h.label === "도보" ? { ...h, label: "지역" } : h));
  const visible = restaurants.slice(0, limit);

  if (loading) {
    return (
      <Shell>
        <p className="px-inline-xxl py-stack-xxxxl text-center text-text-tertiary typography-body-md-regular">
          맛집 목록을 불러오는 중…
        </p>
      </Shell>
    );
  }

  if (error) {
    return (
      <Shell>
        <EmptyState type="error" title="목록을 불러오지 못했습니다." description={error} />
      </Shell>
    );
  }

  if (restaurants.length === 0) {
    return (
      <Shell>
        <EmptyState
          type="noResult"
          title="조건에 맞는 맛집이 없습니다."
          description="검색어 또는 필터를 조정해 주세요."
          action={onReset ? <Button onClick={onReset}>필터 초기화</Button> : undefined}
        />
      </Shell>
    );
  }

  // The table only shows at lg+ (and never in the map sidebar); skip building whichever list is hidden.
  const showCards = cardsOnly || desktop !== true;
  const showTable = !cardsOnly && desktop !== false;

  const cardList = !showCards ? null : (
    <ul>
      {visible.map((r) => (
        <MobileCard
          key={r.slug}
          r={r}
          now={now}
          weekday={weekday}
          nearby={nearby}
          selected={selectedSlug === r.slug}
          onSelect={onSelect}
          onOpenDetail={onOpenDetail}
          showNew={showNew}
          wished={wishlist?.has(r.slug)}
          visitMark={visits?.[r.slug] ?? null}
        />
      ))}
    </ul>
  );

  if (cardsOnly) {
    return (
      <div
        className={cn(
          "min-w-0 overflow-hidden rounded-sm bg-surface-default",
          className,
          compact && "max-h-full overflow-y-auto",
        )}
      >
        {cardList}
        {restaurants.length > limit ? (
          <div className="flex justify-center border-t border-border-default px-inline-lg py-stack-lg">
            <Button onClick={showMore}>
              더 보기 ({limit.toLocaleString("ko-KR")} / {restaurants.length.toLocaleString("ko-KR")})
            </Button>
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div className={cn("overflow-hidden rounded-sm bg-surface-default", className, compact && "max-h-full overflow-y-auto")}>
      {showCards ? <div className="lg:hidden">{cardList}</div> : null}

      <div aria-hidden className={cn("hidden bg-surface-subtle lg:grid", COLUMNS)}>
        {heads.map((h) => (
          <div
            key={h.label}
            className={cn(
              "flex h-size-control-lg items-center px-inline-md text-text-secondary typography-label-md-medium",
              h.align === "right" && "justify-end",
            )}
          >
            {h.label}
          </div>
        ))}
      </div>
      <ul className="hidden lg:block">
        {(showTable ? visible : []).map((r) => (
          <TableRow
            key={r.slug}
            r={r}
            now={now}
            weekday={weekday}
            nearby={nearby}
            selected={selectedSlug === r.slug}
            onSelect={onSelect}
            onOpenDetail={onOpenDetail}
            showNew={showNew}
            wished={wishlist?.has(r.slug)}
            visitMark={visits?.[r.slug] ?? null}
          />
        ))}
      </ul>
      {restaurants.length > limit ? (
        <div className="flex justify-center border-t border-border-default px-inline-lg py-stack-lg">
          <Button onClick={showMore}>
            더 보기 ({limit.toLocaleString("ko-KR")} / {restaurants.length.toLocaleString("ko-KR")})
          </Button>
        </div>
      ) : null}
    </div>
  );
});
