import Link from "next/link";
import { FamilyLogo } from "@/components/atlas/FamilyLogo";
import { Follow } from "@/components/atlas/Discovery";
import { getCatalogEntries } from "@/lib/atlas/serverCatalog";

export const metadata = { title: "Model families" };

export default async function FamiliesPage() {
  const entries = await getCatalogEntries();
  if (!entries) return (
    <section className="surface mt-6 p-6">
      <h1 className="font-display text-2xl font-semibold">Family catalog unavailable</h1>
      <Link className="text-sm text-meta" href="/models">Browse the model catalog →</Link>
    </section>
  );
  const groups = new Map<string, typeof entries>();
  for (const entry of entries) {
    const group = groups.get(entry.family.id) ?? [];
    group.push(entry);
    groups.set(entry.family.id, group);
  }
  return (
    <section>
      <header className="mast">
        <div>
          <div className="eyebrow">Directory</div>
          <h1>Model families</h1>
        </div>
        <p className="text-sm text-muted">Follow families to personalize your dashboard on this device.</p>
      </header>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {[...groups.values()]
          .sort(([a], [b]) => a.family.name.localeCompare(b.family.name))
          .map((group) => {
            const { family } = group[0];
            const releases = new Set(group.map((entry) => entry.release.id)).size;
            return (
              <article key={family.id} className="surface flex items-center gap-2 p-4">
                <Link
                  href={`/families/${encodeURIComponent(family.id)}`}
                  prefetch={false}
                  className="flex min-w-0 flex-1 items-center gap-3 hover:text-meta"
                >
                  <FamilyLogo familyId={family.id} familyName={family.name} size={36} />
                  <div className="min-w-0">
                    <h2 className="font-display text-xl font-semibold">{family.name}</h2>
                    <p className="text-xs text-muted">
                      {family.vendor} · {releases} {releases === 1 ? "release" : "releases"}
                    </p>
                  </div>
                </Link>
                <Follow id={family.id} name={family.name} />
              </article>
            );
          })}
      </div>
    </section>
  );
}
