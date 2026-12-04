"use client";

import { useMemo } from "react";
import { usePageState } from "@/lib/hooks/use-page-state";
import { Card, CardContent } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { formatWeight } from "@/lib/format";
import { possibleWeight, type BestOfSettings } from "@/lib/grading/analytics-rank";
import type { AssessmentPerformance, MarkEntry, RankedPerformance } from "./performance-table";

// the parts of the course a TA can see averages for (mid/final aren't in Analytics)
const CATEGORIES = ["overall", "assignment", "quiz", "cp", "project"] as const;
type Category = (typeof CATEGORIES)[number];

const LABELS: Record<Category, string> = {
  overall: "Overall",
  assignment: "Assignments",
  quiz: "Quizzes",
  cp: "Class Participation",
  project: "Project",
};

type Stats = {
  avg: number;
  median: number;
  high: number;
  low: number;
  possible: number;
  count: number;
};

function statsFor(values: number[], possible: number): Stats | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return {
    avg: values.reduce((s, v) => s + v, 0) / values.length,
    median: sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2,
    high: sorted[sorted.length - 1],
    low: sorted[0],
    possible,
    count: values.length,
  };
}

const pct = (v: number, of: number) => (of > 0 ? `${Math.round((v / of) * 1000) / 10}%` : "—");

/** class average for each part of the course, with or without best-of */
export function ClassAverages({
  students,
  assessments,
  marks,
  bestOf,
  scId,
}: {
  students: RankedPerformance[];
  assessments: AssessmentPerformance[];
  marks: MarkEntry[];
  bestOf: BestOfSettings;
  scId: string;
}) {
  const [selected, setSelected] = usePageState<Category>(`analytics:${scId}:avg-category`, "overall", (v): v is Category =>
    (CATEGORIES as readonly unknown[]).includes(v)
  );
  const [applyBestOf, setApplyBestOf] = usePageState(`analytics:${scId}:avg-best-of`, true);

  const marked = useMemo(() => assessments.filter((a) => a.graded > 0), [assessments]);
  const present = useMemo(
    () => CATEGORIES.filter((c) => c === "overall" || marked.some((a) => a.type === c)),
    [marked]
  );
  const current: Category = present.includes(selected) ? selected : "overall";

  const stats = useMemo(() => {
    const byId = new Map(assessments.map((a) => [a.id, a]));
    // only students with at least one mark; a missing mark counts as 0, like the ranking
    const rolls = new Set(students.filter((s) => s.graded > 0).map((s) => s.roll_number));
    const out = {} as Record<Category, Stats | null>;

    for (const cat of present) {
      const types = cat === "overall" ? new Set(marked.map((a) => a.type)) : new Set([cat]);
      const inCat = marked.filter((a) => types.has(a.type));
      const possible = applyBestOf
        ? possibleWeight(inCat, bestOf)
        : inCat.reduce((s, a) => s + (Number(a.weight) || 0), 0);

      const totals = new Map<string, number>([...rolls].map((r) => [r, 0]));
      for (const m of marks) {
        if (m.score === null || !rolls.has(m.roll_number)) continue;
        if (applyBestOf && !m.counted) continue;
        const a = byId.get(m.assessment_id);
        if (!a || !types.has(a.type) || !a.total_marks) continue;
        totals.set(m.roll_number, (totals.get(m.roll_number) || 0) + (Number(m.score) / a.total_marks) * (Number(a.weight) || 0));
      }
      out[cat] = statsFor([...totals.values()], possible);
    }
    return out;
  }, [students, assessments, marks, bestOf, applyBestOf, marked, present]);

  // what best-of does for each type that has one, in plain words
  const bestOfLines = (["quiz", "assignment", "cp"] as const)
    .map((type) => {
      const n = marked.filter((a) => a.type === type).length;
      if (n === 0) return null;
      const label = LABELS[type].toLowerCase();
      const all = n === 1 ? `the 1 marked ${label.replace(/s$/, "")} counts` : `all ${n} marked ${label} count`;
      const limit = type === "quiz" ? bestOf.quiz : type === "assignment" ? bestOf.assignment : null;
      if (type === "cp") return { type, text: `Class participation: no best-of, ${all}`, on: false };
      if (!limit) return { type, text: `${LABELS[type]}: no best-of, ${all}`, on: false };
      if (limit >= n) return { type, text: `${LABELS[type]}: best ${limit} count. All ${n} marked so far count until more are marked`, on: true };
      return { type, text: `${LABELS[type]}: best ${limit} of ${n} marked count`, on: true };
    })
    .filter((x): x is { type: "quiz" | "assignment" | "cp"; text: string; on: boolean } => x !== null);

  const s = stats[current];

  return (
    <Card data-edge>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold">Class averages</h2>
          <div className="inline-flex rounded-md border p-0.5 text-xs" role="group" aria-label="Best-of">
            {[true, false].map((on) => (
              <button
                key={String(on)}
                type="button"
                onClick={() => setApplyBestOf(on)}
                aria-pressed={applyBestOf === on}
                className={cn(
                  "rounded px-2.5 py-1 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  applyBestOf === on ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted"
                )}
              >
                {on ? "Best-of applied" : "Without best-of"}
              </button>
            ))}
          </div>
        </div>

        {/* one tile per part of the course; the selected one shows details below */}
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5" role="tablist" aria-label="Average for">
          {present.map((cat) => {
            const t = stats[cat];
            const on = cat === current;
            return (
              <button
                key={cat}
                type="button"
                role="tab"
                aria-selected={on}
                onClick={() => setSelected(cat)}
                className={cn(
                  "rounded-lg border px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  on ? "border-primary bg-primary/5" : "hover:bg-muted/50"
                )}
              >
                <span className="block text-xs text-muted-foreground">{LABELS[cat]}</span>
                <span className="tams-numeral block text-lg font-semibold">
                  {t ? `${formatWeight(t.avg)} / ${formatWeight(t.possible)}` : "—"}
                </span>
                <span className="block text-xs text-muted-foreground">{t ? pct(t.avg, t.possible) : "No marks yet"}</span>
              </button>
            );
          })}
        </div>

        {s && (
          <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm sm:grid-cols-4">
            <div>
              <dt className="text-xs text-muted-foreground">Median</dt>
              <dd className="tams-numeral">{formatWeight(s.median)} / {formatWeight(s.possible)}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Highest</dt>
              <dd className="tams-numeral">{formatWeight(s.high)}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Lowest</dt>
              <dd className="tams-numeral">{formatWeight(s.low)}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Students counted</dt>
              <dd className="tams-numeral">{s.count}</dd>
            </div>
          </dl>
        )}

        <div className="space-y-1 border-t pt-3 text-xs">
          <p className="font-medium">Best-of in this class</p>
          {bestOfLines.length === 0 ? (
            <p className="text-muted-foreground">Nothing has been marked yet.</p>
          ) : (
            <ul className="space-y-0.5">
              {bestOfLines.map((l) => (
                <li key={l.type} className="flex items-center gap-2 text-muted-foreground">
                  <span
                    className={cn(
                      "rounded px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider",
                      l.on ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"
                    )}
                  >
                    {l.on ? "On" : "Off"}
                  </span>
                  {l.text}
                </li>
              ))}
            </ul>
          )}
          <p className="text-muted-foreground">
            Averages include every student with at least one mark. A missing mark counts as 0.
          </p>
        </div>
      </CardContent>
    </Card>
  );
}
