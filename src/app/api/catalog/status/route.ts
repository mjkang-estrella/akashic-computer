import { getCatalogStatus } from "@/lib/atlas/serverCatalog";

export const revalidate = 300;

/**
 * Lightweight 5-minute cached status for the homepage sync-age badge so every visitor
 * shares one cached status response instead of subscribing to Convex healthSummary.
 */
export async function GET() {
  const status = await getCatalogStatus();
  if (!status) {
    return Response.json(
      { error: "Status unavailable" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
  return Response.json(status, {
    headers: {
      "Cache-Control": "public, max-age=60, s-maxage=300, stale-while-revalidate=600",
    },
  });
}
