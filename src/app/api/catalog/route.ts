import { getCatalogSnapshot, getRecentChanges } from "@/lib/atlas/serverCatalog";

export const revalidate = 86400;

/**
 * Serves the published catalog snapshot and recent changes from Next.js Data Cache /
 * CDN edge cache so client routes like /search and /compare share cached reads instead
 * of opening a live Convex subscription per visitor.
 */
export async function GET() {
  const [snapshot, recentChanges] = await Promise.all([
    getCatalogSnapshot(),
    getRecentChanges(10),
  ]);
  if (!snapshot) {
    return Response.json(
      { error: "Catalog unavailable" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
  return Response.json(
    {
      entries: snapshot.entries,
      syncedAt: snapshot.syncedAt,
      revision: snapshot.revision,
      recentChanges: recentChanges ?? [],
    },
    {
      headers: {
        "Cache-Control": "public, max-age=60, s-maxage=300, stale-while-revalidate=86400",
      },
    },
  );
}
