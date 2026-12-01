"use client";

export default function WorkspaceError({ retry }: { retry: () => void }) {
  return (
    <section className="p-8">
      <h1 className="font-display text-[22px] font-semibold">Workspace unavailable</h1>
      <p className="my-4 text-[14px]">
        This workspace could not be loaded. Check your account access or try again.
      </p>
      <button
        className="rounded-[7px] border border-line px-3 py-2 text-[13px] font-semibold"
        onClick={() => retry()}
      >
        Try again
      </button>
    </section>
  );
}
