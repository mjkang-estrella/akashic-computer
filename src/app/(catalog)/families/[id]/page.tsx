import Link from "next/link";
import { notFound } from "next/navigation";
import { FamilyLogo } from "@/components/atlas/FamilyLogo";
import { Follow, ReleaseFeed } from "@/components/atlas/Discovery";
import { getCatalogEntries } from "@/lib/atlas/serverCatalog";
import { hydratePublishedEntries } from "@/lib/atlas/published";
import { groupReleases } from "@/lib/atlas/home";
import { intelligenceIndex } from "@/lib/atlas/capabilityData";

type Props = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: Props) {
  const { id } = await params;
  const entry = (await getCatalogEntries())?.find((e) => e.family.id === id);
  return { title: entry ? `${entry.family.name} releases` : "Model family" };
}

export default async function FamilyPage({ params }: Props) {
  const { id } = await params;
  const catalog = await getCatalogEntries();
  if (!catalog) return (
    <section className="surface mt-6 p-6">
      <h1 className="font-display text-2xl font-semibold">Family catalog unavailable</h1>
      <Link className="text-sm text-meta" href="/models">Browse the model catalog →</Link>
    </section>
  );
  const members = catalog.filter((e) => e.family.id === id);
  if (!members.length) notFound();
  const { family } = members[0];
  const index = intelligenceIndex(members);
  const { entries } = hydratePublishedEntries(members);
  const releases = groupReleases(entries, index.scores, true);
  const formats = [...new Set(entries.flatMap((e) => e.quantizations))];
  return (
    <section className="pt-6">
      <Link className="text-sm text-meta" href="/families">
        ← All families
      </Link>
      <header className="mast">
        <div className="flex items-center gap-4">
          <FamilyLogo familyId={id} familyName={family.name} size={50} />
          <div>
            <div className="eyebrow">{family.vendor}</div>
            <h1>{family.name}</h1>
          </div>
        </div>
        <Follow id={id} name={family.name} />
      </header>
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
        <section className="surface">
          <h2 className="p-4 font-display text-xl font-semibold">Release history</h2>
          <ReleaseFeed releases={releases} family />
        </section>
        <aside className="surface grid gap-4 p-5 text-sm">
          <h2 className="font-display text-xl font-semibold">Family overview</h2>
          <p>
            {releases.length} {releases.length === 1 ? "release" : "releases"} · {entries.length} model sizes
          </p>
          <div className="flex flex-wrap items-center justify-between gap-2 border-y border-line py-3">
            <span>{family.vendor}</span>
            <Follow id={"publisher:" + family.vendor} name={family.vendor + " releases"} />
          </div>
          <div className="flex flex-wrap gap-1">
            {formats.map((format) => (
              <Link
                key={format}
                className="size-link"
                href={`/models?family=${encodeURIComponent(id)}&quant=${encodeURIComponent(format)}`}
              >
                {format}
              </Link>
            ))}
          </div>
          {Object.keys(index.scores).length > 0 && (
            <p className="text-xs leading-5 text-muted">
              AA scores show the Artificial Analysis Intelligence Index {index.version} for evaluated sizes.
            </p>
          )}
          <Link href={`/models?family=${encodeURIComponent(id)}`} className="font-semibold text-meta">
            Browse models and variants →
          </Link>
        </aside>
      </div>
    </section>
  );
}
