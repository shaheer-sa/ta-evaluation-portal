"use client";

import { useEffect, useState } from "react";
import { FileText, Loader2, Paperclip, RotateCcw } from "lucide-react";

type Attachment = { id: string; name: string; type: string; size: number | null; url: string };

/** the photos / PDFs a student added to a query (links are short-lived, so they're loaded when opened) */
export function QueryAttachments({ queryId, count }: { queryId: string; count: number }) {
  const [items, setItems] = useState<Attachment[] | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [tries, setTries] = useState(0);

  useEffect(() => {
    if (count <= 0) return;
    let cancelled = false;
    setLoading(true);
    setError("");
    fetch(`/api/queries/attachments?queryId=${encodeURIComponent(queryId)}`)
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Couldn't load the files.");
        if (!cancelled) setItems(Array.isArray(data.attachments) ? data.attachments : []);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof TypeError ? "Couldn't reach the server. Check your internet." : err instanceof Error ? err.message : "Couldn't load the files.");
      })
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [queryId, count, tries]);

  if (count <= 0) return null;

  return (
    <div className="space-y-2">
      <p className="flex items-center gap-1 text-xs font-medium text-muted-foreground">
        <Paperclip className="h-3.5 w-3.5" aria-hidden="true" /> Attachments ({count})
      </p>
      {loading ? (
        <p className="flex items-center gap-1 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading files…
        </p>
      ) : error ? (
        <p className="flex flex-wrap items-center gap-2 text-xs text-destructive">
          {error}
          <button
            type="button"
            onClick={() => setTries((t) => t + 1)}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-foreground hover:bg-muted"
          >
            <RotateCcw className="h-3 w-3" /> Try again
          </button>
        </p>
      ) : items && items.length === 0 ? (
        <p className="text-xs text-muted-foreground">The files couldn&apos;t be found.</p>
      ) : (
        <ul className="flex flex-wrap gap-2">
          {(items || []).map((a) => (
            <li key={a.id}>
              <a
                href={a.url}
                target="_blank"
                rel="noopener noreferrer"
                className="flex w-28 flex-col overflow-hidden rounded-md border bg-muted/30 hover:border-primary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                aria-label={`Open ${a.name} in a new tab`}
              >
                {a.type.startsWith("image/") ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={a.url} alt="" loading="lazy" className="h-20 w-full object-cover" />
                ) : (
                  <span className="flex h-20 items-center justify-center text-muted-foreground">
                    <FileText className="h-8 w-8" aria-hidden="true" />
                  </span>
                )}
                <span className="truncate px-1.5 py-1 text-[11px]" title={a.name}>
                  {a.name}
                </span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
