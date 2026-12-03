import { isValidCatalogSlug } from "@/lib/atlas/cacheTags";
import { getCatalogEntry } from "@/lib/atlas/serverCatalog";

export const revalidate = 86400;

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ slug: string }> },
) {
  const { slug } = await params;
  if (!isValidCatalogSlug(slug)) {
    return Response.json(
      { entry: null },
      {
        status: 404,
        headers: { "Cache-Control": "public, max-age=300, s-maxage=3600" },
      },
    );
  }
  const entry = await getCatalogEntry(slug);
  if (entry === undefined) {
    return Response.json(
      { error: "Catalog unavailable" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
  if (entry === null) {
    return Response.json(
      { entry: null },
      {
        status: 404,
        headers: { "Cache-Control": "public, max-age=60, s-maxage=300, stale-while-revalidate=3600" },
      },
    );
  }
  return Response.json(
    { entry },
    {
      headers: {
        "Cache-Control": "public, max-age=60, s-maxage=300, stale-while-revalidate=86400",
      },
    },
  );
}
