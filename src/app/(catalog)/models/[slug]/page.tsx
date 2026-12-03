import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ModelDetailRoute } from "@/components/atlas/ModelDetailRoute";
import { modelDescription } from "@/lib/atlas/models";
import { hydratePublishedEntries } from "@/lib/atlas/published";
import { getCapabilityComparisons } from "@/lib/atlas/capabilityData";
import { getCatalogEntry, getGgufFilesForModel } from "@/lib/atlas/serverCatalog";

type Props = { params: Promise<{ slug: string }> };

// Render each model on its first visit, then serve it as ISR until Convex revalidates its
// tag; the page carries only this model's entry, so other models' changes leave it as is.
export async function generateStaticParams() {
  return [];
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const published = await getCatalogEntry(slug);
  if (!published) return { title: published === null ? "Model not found" : "Model" };
  const entry = hydratePublishedEntries([published]).entries[0];
  const formats = [...new Set(entry.artifacts.map((artifact) => artifact.format))].filter((format) => format !== "Unknown");
  const description = `${modelDescription(entry)}${formats.length ? ` Artifacts: ${formats.join(", ")}.` : ""}`;
  return {
    title: entry.name,
    description,
    alternates: {
      canonical: `/models/${slug}`,
      // Like the visible RSS link, advertise the feed only once it has items; crawlers
      // otherwise fetch an empty feed for every model.
      ...(entry.materialChanges.length > 0
        ? { types: { "application/rss+xml": [{ url: `/models/${slug}/feed.xml`, title: `${entry.name} material changes` }] } }
        : {}),
    },
    openGraph: { title: entry.name, description, type: "article", url: `/models/${slug}` },
    twitter: { card: "summary_large_image", title: entry.name, description },
  };
}

export default async function ModelPage({ params }: Props) {
  const { slug } = await params;
  const published = await getCatalogEntry(slug);
  // Undefined means the catalog was unreachable; the browser fallback decides then.
  if (published === null) notFound();
  const ggufRepos = published
    ? published.artifacts
        .filter((artifact) => artifact.format.toUpperCase() === "GGUF")
        .map((artifact) => artifact.repo)
    : [];
  const initialGgufFiles = published
    ? await getGgufFilesForModel(slug, ggufRepos)
    : undefined;
  return (
    <ModelDetailRoute
      slug={slug}
      initialEntry={published}
      initialGgufFiles={initialGgufFiles}
      capabilityComparisons={published ? getCapabilityComparisons(published) : {}}
    />
  );
}
