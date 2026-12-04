"use client";

import { Fragment, useEffect, useState } from "react";
import { usePageState } from "@/lib/hooks/use-page-state";
import { Card, CardContent } from "@/components/ui/card";
import type { AssessmentPerformance, MarkEntry } from "./performance-table";
import { focusStudent } from "./focus-student";

type Kind = "max" | "min" | "avg";
type Pick = { id: string; kind: Kind } | null;
const KIND_LABEL: Record<Kind, string> = { max: "Max", min: "Min", avg: "Avg" };

export function AssessmentStats({
  assessments,
  marks,
  names,
  scId,
}: {
  assessments: AssessmentPerformance[];
  marks: MarkEntry[];
  // roll number -> student name
  names: Record<string, string>;
  scId: string;
}) {
  const [open, setOpen] = usePageState<Pick>(
    `analytics:${scId}:stats-open`,
    null,
    (v): v is Pick => v === null || (typeof v === "object" && typeof (v as { id?: unknown }).id === "string" && ["max", "min", "avg"].includes((v as { kind?: string }).kind ?? ""))
  );
  // picks which of the equally-average students is shown; random per visit
  // (set after the page loads so the server and browser render the same first)
  const [seed, setSeed] = useState(0);
  useEffect(() => setSeed(Math.random()), []);

  const toggle = (id: string, kind: Kind) =>
    setOpen((prev) => (prev && prev.id === id && prev.kind === kind ? null : { id, kind }));

  // everyone who got exactly this score on this assessment (ties included)
  const scoredBy = (assessmentId: string, score: number) =>
    marks
      .filter(
        (m) =>
          m.assessment_id === assessmentId &&
          m.score !== null &&
          Math.abs(Number(m.score) - Number(score)) < 1e-9 &&
          names[m.roll_number] !== undefined
      )
      .map((m) => ({ roll: m.roll_number, name: names[m.roll_number] }))
      .sort((x, y) => x.roll.localeCompare(y.roll, undefined, { numeric: true }));

  // the student whose score is closest to the average (one of them, at random, if several are equally close)
  const averageStudent = (a: AssessmentPerformance) => {
    if (a.avg === null) return null;
    const avg = Number(a.avg);
    const scored = marks.filter(
      (m) => m.assessment_id === a.id && m.score !== null && names[m.roll_number] !== undefined
    );
    if (scored.length === 0) return null;
    const best = Math.min(...scored.map((m) => Math.abs(Number(m.score) - avg)));
    const closest = scored
      .filter((m) => Math.abs(Math.abs(Number(m.score) - avg) - best) < 1e-9)
      .sort((x, y) => x.roll_number.localeCompare(y.roll_number, undefined, { numeric: true }));
    const pick = closest[Math.min(closest.length - 1, Math.floor(seed * closest.length))];
    return { roll: pick.roll_number, name: names[pick.roll_number], score: Number(pick.score), ties: closest.length };
  };

  const ScoreButton = ({ a, kind }: { a: AssessmentPerformance; kind: Kind }) => {
    const value = kind === "max" ? a.high : kind === "min" ? a.low : a.avg;
    if (value === null) return <>—</>;
    const isOpen = open?.id === a.id && open.kind === kind;
    // hover shows who scored it (first 3, then "+N more")
    let tip: string;
    if (kind === "avg") {
      const s = averageStudent(a);
      tip = s ? `Closest to average: ${s.name} (${s.roll}) scored ${s.score}` : "No active student";
    } else {
      const who = scoredBy(a.id, value);
      const shown = who.slice(0, 3).map((w) => `${w.name} (${w.roll})`).join(", ");
      tip = who.length === 0 ? "No active student" : who.length > 3 ? `${shown} +${who.length - 3} more` : shown;
    }
    return (
      <button
        type="button"
        onClick={() => toggle(a.id, kind)}
        aria-expanded={isOpen}
        aria-label={`${KIND_LABEL[kind]} ${value}: ${tip}`}
        data-tip={tip}
        data-tip-pos="left"
        data-tip-fast=""
        className={`rounded px-1.5 py-0.5 underline decoration-dotted underline-offset-4 transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
          isOpen ? "bg-muted font-semibold" : ""
        }`}
      >
        {value}
      </button>
    );
  };

  return (
    <Card data-edge className="mb-8">
      <CardContent>
        <div className="tams-table-wrap">
          <table className="tams-table">
            <thead>
              <tr>
                <th>Assessment</th>
                <th className="tams-numeral">Total Marks</th>
                <th className="tams-numeral">Graded</th>
                <th className="tams-numeral">Average</th>
                <th className="tams-numeral">Max</th>
                <th className="tams-numeral">Min</th>
              </tr>
            </thead>
            <tbody>
              {assessments.length === 0 ? (
                <tr>
                  <td colSpan={6} className="text-center text-muted-foreground py-8">
                    No assessments found.
                  </td>
                </tr>
              ) : (
                assessments.map((a) => {
                  const isOpen = open?.id === a.id;
                  const value = isOpen ? (open.kind === "max" ? a.high : open.kind === "min" ? a.low : a.avg) : null;
                  const avgPick = isOpen && open.kind === "avg" ? averageStudent(a) : null;
                  const who =
                    isOpen && value !== null
                      ? open.kind === "avg"
                        ? avgPick
                          ? [{ roll: avgPick.roll, name: avgPick.name }]
                          : []
                        : scoredBy(a.id, value)
                      : [];
                  return (
                    <Fragment key={a.id}>
                      <tr className="transition-colors">
                        <td>{a.title}</td>
                        <td className="tams-numeral">{a.total_marks}</td>
                        <td className="tams-numeral">{a.graded}</td>
                        <td className="tams-numeral">
                          <ScoreButton a={a} kind="avg" />
                        </td>
                        <td className="tams-numeral">
                          <ScoreButton a={a} kind="max" />
                        </td>
                        <td className="tams-numeral">
                          <ScoreButton a={a} kind="min" />
                        </td>
                      </tr>
                      {isOpen && (
                        <tr className="bg-muted/30">
                          <td colSpan={6} className="text-sm">
                            <span className="font-medium">
                              {KIND_LABEL[open.kind]} {value} / {a.total_marks}
                            </span>
                            <span className="text-muted-foreground">
                              {open.kind === "avg"
                                ? avgPick
                                  ? ` · closest to the average: scored ${avgPick.score}${avgPick.ties > 1 ? ` (one of ${avgPick.ties} equally close)` : ""} · `
                                  : " · no active student"
                                : ` · scored by ${who.length === 0 ? "no active student" : who.length === 1 ? "" : `${who.length} students: `}`}
                            </span>
                            {who.map((w, i) => (
                              <span key={w.roll}>
                                {i > 0 && ", "}
                                <button
                                  type="button"
                                  onClick={() => focusStudent(w.roll)}
                                  className="rounded px-0.5 font-medium underline decoration-dotted underline-offset-4 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                >
                                  {w.name} <span className="font-normal text-muted-foreground">({w.roll})</span>
                                </button>
                              </span>
                            ))}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}
