import { NextRequest, NextResponse } from "next/server";
import {
  filterRestaurants,
  loadCatalog,
  uniqueTags,
  uniqueValues,
} from "@/lib/restaurants";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const catalog = await loadCatalog();
    const { searchParams } = request.nextUrl;
    const filtered = filterRestaurants(catalog.restaurants, {
      q: searchParams.get("q") ?? undefined,
      category: searchParams.get("category") ?? undefined,
      area: searchParams.get("area") ?? undefined,
      tag: searchParams.get("tag") ?? undefined,
    });

    return NextResponse.json({
      updatedAt: catalog.updatedAt,
      source: catalog.source,
      total: catalog.restaurants.length,
      count: filtered.length,
      restaurants: filtered,
      facets: {
        categories: uniqueValues(catalog.restaurants, "category"),
        areas: uniqueValues(catalog.restaurants, "area"),
        tags: uniqueTags(catalog.restaurants),
      },
    });
  } catch (error) {
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : "Failed to load restaurants",
      },
      { status: 500 },
    );
  }
}
