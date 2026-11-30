"use client";

import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ChevronDown, ChevronRight, Loader2, RotateCcw, Sparkles } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { formatWeight } from "@/lib/format";
import { possibleWeight, type BestOfSettings } from "@/lib/analytics-rank";
import { buildPlan, splitBonus, totalFor, type CurveAssessment, type CurveMarks, type CurveMethod } from "@/lib/curve";
import type { AssessmentPerformance, MarkEntry, RankedPerformance } from "./performance-table";

const CATEGORY_LABELS: Record<string, string> = {
  overall: "Overall (all of the below)",
  quiz: "Quizzes",
  assignment: "Assignments",
  cp: "Class Participation",
  project: "Project",
};

const METHODS: Record<CurveMethod, { label: string; help: string }> = {
  fair: {
    label: "Close the gap (keeps ranking)",
    help: "Recommended. Each student gets the same share of the marks they're missing, so the lowest gain the most. Gaps get smaller but never close: nobody passes a student who was ahead of them, so students who did better stay ahead.",
  },
  flat: {
    label: "Same bonus for everyone",
    help: "Every student it applies to gets the same extra absolutes (never past full marks).",
  },
  scale: {
    label: "Scale up",
    help: "Marks are multiplied by the same factor (never past full marks). Higher scorers gain more.",
  },
};

const MAX_WRONG = 5;
const LOCK_SECONDS = 60;

type Change = { roll: string; name: string; assessmentId: string; title: string; from: number; to: number };

export function CurvePlanner({
  scId,
  classLabel,
  students,
  assessments,
  marks,
  bestOf,
}: {
  scId: string;
  classLabel: string;
  students: RankedPerformance[];
  assessments: AssessmentPerformance[];
  marks: MarkEntry[];
  bestOf: BestOfSettings;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);

  // ── settings
  const marked = useMemo(() => assessments.filter((a) => a.graded > 0 && a.total_marks > 0), [assessments]);
  const types = useMemo(() => ["quiz", "assignment", "cp", "project"].filter((t) => marked.some((a) => a.type === t)), [marked]);
  const [category, setCategory] = useState<string>("quiz");
  const cat = category === "overall" || types.includes(category) ? category : types[0] || "overall";
  const [applyBestOf, setApplyBestOf] = useState(true);
  const [target, setTarget] = useState("");
  const [method, setMethod] = useState<CurveMethod>("fair");
  const [includeAbove, setIncludeAbove] = useState(false);
  const [step, setStep] = useState(0.5);
  const [showAll, setShowAll] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);

  // ── data in the planner's shape
  const curveAssessments: CurveAssessment[] = useMemo(
    () =>
      marked
        .filter((a) => (cat === "overall" ? types.includes(a.type) : a.type === cat))
        .map((a) => ({ id: a.id, title: a.title, type: a.type, total: Number(a.total_marks), weight: Number(a.weight) || 0 })),
    [marked, cat, types]
  );
  const curveMarks: CurveMarks = useMemo(() => {
    const out: CurveMarks = new Map();
    for (const m of marks) {
      if (!out.has(m.roll_number)) out.set(m.roll_number, new Map());
      out.get(m.roll_number)!.set(m.assessment_id, { score: m.score === null ? null : Number(m.score), counted: m.counted });
    }
    return out;
  }, [marks]);
  const people = useMemo(
    () => students.filter((s) => s.graded > 0).map((s) => ({ roll: s.roll_number, name: s.full_name })),
    [students]
  );
  const possible = useMemo(
    () =>
      applyBestOf
        ? possibleWeight(curveAssessments.map((a) => ({ type: a.type, weight: a.weight, graded: 1 })), bestOf)
        : curveAssessments.reduce((s, a) => s + a.weight, 0),
    [curveAssessments, applyBestOf, bestOf]
  );
  const currentAvg = useMemo(
    () => (people.length ? people.reduce((s, p) => s + totalFor(p.roll, curveAssessments, curveMarks, applyBestOf), 0) / people.length : 0),
    [people, curveAssessments, curveMarks, applyBestOf]
  );
  const currentPct = possible > 0 ? (currentAvg / possible) * 100 : 0;

  const targetNum = target.trim() === "" ? null : Number(target);
  const targetError =
    targetNum === null
      ? null
      : !Number.isFinite(targetNum) || targetNum <= 0 || targetNum > 100
        ? "Enter a percentage between 1 and 100."
        : targetNum <= currentPct
          ? `The class is already at ${formatWeight(currentPct)}%. Pick a higher target.`
          : null;

  // ── which assessments get extra marks. `chosen` is what the plan uses; `picked` is
  // the TA's ticks, used once they press "Apply to all students". Reset per category.
  const allIds = useMemo(() => curveAssessments.map((a) => a.id), [curveAssessments]);
  const [chosen, setChosen] = useState<Set<string> | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  useEffect(() => {
    setChosen(null);
    setPicked(new Set(allIds));
  }, [cat, allIds]);
  const chosenSet = useMemo(() => chosen ?? new Set(allIds), [chosen, allIds]);
  const pickedChanged = picked.size !== chosenSet.size || [...picked].some((id) => !chosenSet.has(id));

  const plan = useMemo(() => {
    if (targetNum === null || targetError || possible <= 0 || people.length === 0) return null;
    return buildPlan(people, curveAssessments, curveMarks, possible, {
      method,
      targetPct: targetNum,
      includeAbove,
      applyBestOf,
      step,
      allowed: chosenSet,
    });
  }, [targetNum, targetError, possible, people, curveAssessments, curveMarks, method, includeAbove, applyBestOf, step, chosenSet]);

  // ── marks typed in by hand: roll -> assessment -> value. They're kept when the
  // settings change (the rest re-balances around them) until the TA resets them.
  const [handEdits, setHandEdits] = useState<Map<string, Map<string, number>>>(new Map());
  const byId = useMemo(() => new Map(curveAssessments.map((a) => [a.id, a])), [curveAssessments]);
  // hand edits that still apply (this category, an assessment that still gets extra marks)
  const activeEdits = useMemo(() => {
    const out = new Map<string, Map<string, number>>();
    for (const [roll, m] of handEdits) {
      const kept = new Map([...m].filter(([id]) => byId.has(id) && chosenSet.has(id)));
      if (kept.size > 0) out.set(roll, kept);
    }
    return out;
  }, [handEdits, byId, chosenSet]);
  const editCount = [...activeEdits.values()].reduce((s, m) => s + m.size, 0);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  // final marks per student (the plan, re-balanced around any hand edits)
  const finalRows = useMemo(() => {
    if (!plan) return [];
    return plan.students.map((s) => {
      const locked = activeEdits.get(s.roll);
      const items = s.items.map((i) => byId.get(i.id)!).filter(Boolean);
      const originals = new Map(s.items.map((i) => [i.id, i.original]));
      const values =
        locked && locked.size > 0
          ? splitBonus(items, originals, s.planned - s.current, step, locked)
          : new Map(s.items.map((i) => [i.id, i.suggested]));
      const after = totalFor(s.roll, curveAssessments, curveMarks, applyBestOf, values);
      return { ...s, values, after, edited: !!locked && locked.size > 0 };
    });
  }, [plan, activeEdits, byId, step, curveAssessments, curveMarks, applyBestOf]);

  const changes: Change[] = useMemo(
    () =>
      finalRows.flatMap((r) =>
        r.items
          .filter((i) => Math.abs((r.values.get(i.id) ?? i.original) - i.original) > 1e-9)
          .map((i) => ({
            roll: r.roll,
            name: r.name,
            assessmentId: i.id,
            title: byId.get(i.id)?.title || "",
            from: i.original,
            to: r.values.get(i.id) ?? i.original,
          }))
      ),
    [finalRows, byId]
  );
  const changedStudents = new Set(changes.map((c) => c.roll)).size;
  const newAvg = finalRows.length ? finalRows.reduce((s, r) => s + r.after, 0) / finalRows.length : currentAvg;
  const rowsShown = finalRows
    .filter((r) => showAll || Math.abs(r.after - r.current) > 1e-9)
    .sort((a, b) => a.current - b.current || a.roll.localeCompare(b.roll, undefined, { numeric: true }));

  function commitEdit(roll: string, id: string, original: number) {
    const key = `${roll}:${id}`;
    const raw = drafts[key];
    if (raw === undefined) return;
    const a = byId.get(id);
    const v = Number(raw);
    let error = "";
    if (raw.trim() === "" || !Number.isFinite(v)) error = "Enter a number.";
    else if (v < original - 1e-9) error = `Can't be below the original ${original}.`;
    else if (a && v > a.total + 1e-9) error = `Can't be above the max of ${a.total}.`;
    setFieldErrors((e) => ({ ...e, [key]: error }));
    setDrafts((d) => {
      const next = { ...d };
      delete next[key];
      return next;
    });
    if (error) return;
    setHandEdits((prev) => {
      const byRoll = new Map(prev);
      const mine = new Map(byRoll.get(roll) || []);
      mine.set(id, Math.round(v * 10000) / 10000);
      byRoll.set(roll, mine);
      return byRoll;
    });
  }

  function resetStudent(roll: string) {
    setHandEdits((prev) => {
      const byRoll = new Map(prev);
      byRoll.delete(roll);
      return byRoll;
    });
    setFieldErrors((e) => Object.fromEntries(Object.entries(e).filter(([k]) => !k.startsWith(`${roll}:`))));
  }

  // ── "Apply to all students": use the ticked assessments for everyone
  const [applyAskOpen, setApplyAskOpen] = useState(false);
  const editedStudents = useMemo(
    () =>
      [...activeEdits].map(([roll, m]) => ({
        roll,
        name: people.find((p) => p.roll === roll)?.name || roll,
        items: [...m.keys()].map((id) => ({ id, title: byId.get(id)?.title || "", dropped: !picked.has(id) })),
      })),
    [activeEdits, people, byId, picked]
  );

  function applyPicked(keepEdits: boolean) {
    if (picked.size === 0) return;
    if (keepEdits) {
      // keep hand edits, except on assessments that no longer get extra marks
      setHandEdits((prev) => {
        const next = new Map<string, Map<string, number>>();
        for (const [roll, m] of prev) {
          const kept = new Map([...m].filter(([id]) => !byId.has(id) || picked.has(id)));
          if (kept.size > 0) next.set(roll, kept);
        }
        return next;
      });
    } else {
      setHandEdits(new Map());
      setFieldErrors({});
    }
    setDrafts({});
    setChosen(new Set(picked));
    setApplyAskOpen(false);
    toast.success(`Plan updated for all students using ${picked.size} assessment${picked.size === 1 ? "" : "s"}.`, { id: "curve-apply" });
  }

  // ── saving: confirm, then password
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const [stale, setStale] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [wrong, setWrong] = useState(0);
  const [lockedUntil, setLockedUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (lockedUntil <= now) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [lockedUntil, now]);
  const lockLeft = Math.max(0, Math.ceil((lockedUntil - now) / 1000));

  async function submit() {
    if (savingRef.current || lockLeft > 0 || !password || changes.length === 0) return;
    savingRef.current = true;
    setSaving(true);
    setPasswordError("");
    try {
      const res = await fetch("/api/grading/curve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          scId,
          password,
          changes: changes.map((c) => ({ roll: c.roll, assessmentId: c.assessmentId, from: c.from, to: c.to })),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        toast.success(`Updated ${data.updated} mark${data.updated === 1 ? "" : "s"} for ${data.students} student${data.students === 1 ? "" : "s"}.`, { id: "curve" });
        setPasswordOpen(false);
        setPassword("");
        setWrong(0);
        setTarget("");
        setHandEdits(new Map());
        setChosen(null);
        router.refresh();
        return;
      }
      setPassword("");
      if (data.code === "wrong_password") {
        const n = wrong + 1;
        setWrong(n);
        if (n >= MAX_WRONG) {
          setLockedUntil(Date.now() + LOCK_SECONDS * 1000);
          setNow(Date.now());
          setWrong(0);
          setPasswordError(`Too many wrong tries. Please wait ${LOCK_SECONDS} seconds.`);
        } else {
          setPasswordError(`That password is wrong. ${MAX_WRONG - n} ${MAX_WRONG - n === 1 ? "try" : "tries"} left.`);
        }
      } else if (data.code === "stale") {
        setStale(true);
        setPasswordError(data.error || "Some marks changed since you made this plan. Reload the page.");
      } else if (res.status === 401) {
        setPasswordError("Your session has ended. Please sign in again.");
      } else {
        setPasswordError(data.error || "Couldn't update the marks. Please try again.");
      }
    } catch {
      setPasswordError("Couldn't reach the server. Check your internet and try again. Nothing was changed.");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  if (marked.length === 0) return null;

  return (
    <Card data-edge>
      <CardContent className="space-y-4">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          className="flex w-full items-center justify-between gap-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded"
        >
          <span className="flex items-center gap-2 text-base font-semibold">
            <Sparkles className="h-4 w-4 text-primary" aria-hidden="true" />
            Curve planner
          </span>
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            Plan extra marks to reach a class average
            {open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
          </span>
        </button>

        {open && (
          <>
            <div className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">Category</span>
                <select
                  value={cat}
                  onChange={(e) => setCategory(e.target.value)}
                  className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {types.map((t) => (
                    <option key={t} value={t}>
                      {CATEGORY_LABELS[t]}
                    </option>
                  ))}
                  {types.length > 1 && <option value="overall">{CATEGORY_LABELS.overall}</option>}
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">Method</span>
                <select
                  value={method}
                  onChange={(e) => setMethod(e.target.value as CurveMethod)}
                  className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {(Object.keys(METHODS) as CurveMethod[]).map((m) => (
                    <option key={m} value={m}>
                      {METHODS[m].label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">
                  Target class average (now {formatWeight(currentPct)}% = {formatWeight(currentAvg)} / {formatWeight(possible)})
                </span>
                <div className="flex items-center gap-2">
                  <Input
                    type="number"
                    inputMode="decimal"
                    min={1}
                    max={100}
                    step="any"
                    value={target}
                    onChange={(e) => setTarget(e.target.value)}
                    onWheel={(e) => e.currentTarget.blur()}
                    placeholder="e.g. 70"
                    aria-invalid={!!targetError}
                    className="h-9 w-28"
                  />
                  <span className="text-muted-foreground">%</span>
                  {targetNum !== null && !targetError && (
                    <span className="text-xs text-muted-foreground">= {formatWeight((targetNum / 100) * possible)} / {formatWeight(possible)}</span>
                  )}
                </div>
                {targetError && <span className="block text-xs text-destructive">{targetError}</span>}
              </label>
              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">Round new marks to</span>
                <select
                  value={step}
                  onChange={(e) => setStep(Number(e.target.value))}
                  className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <option value={0.5}>Half marks (0.5)</option>
                  <option value={1}>Whole marks</option>
                  <option value={0.25}>Quarter marks (0.25)</option>
                  <option value={0.01}>2 decimals</option>
                </select>
              </label>
              <div className="flex flex-col justify-end gap-2 text-sm">
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={includeAbove} onChange={(e) => setIncludeAbove(e.target.checked)} className="h-4 w-4" />
                  Also give extra marks to students above the target
                </label>
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={applyBestOf} onChange={(e) => setApplyBestOf(e.target.checked)} className="h-4 w-4" />
                  Apply best-of
                </label>
              </div>
            </div>

            {/* which assessments the extra marks go on */}
            <div className="space-y-2 rounded-lg border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-medium">Give extra marks on</span>
                <div className="flex gap-1 text-xs">
                  <button
                    type="button"
                    onClick={() => setPicked(new Set(allIds))}
                    className="rounded px-2 py-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    Select all
                  </button>
                  <button
                    type="button"
                    onClick={() => setPicked(new Set())}
                    className="rounded px-2 py-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    Clear
                  </button>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                {curveAssessments.map((a) => {
                  const on = picked.has(a.id);
                  return (
                    <label
                      key={a.id}
                      className={cn(
                        "flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-xs transition-colors",
                        on ? "border-primary bg-primary/10" : "text-muted-foreground hover:bg-muted/50"
                      )}
                    >
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={(e) =>
                          setPicked((prev) => {
                            const next = new Set(prev);
                            if (e.target.checked) next.add(a.id);
                            else next.delete(a.id);
                            return next;
                          })
                        }
                        className="h-3.5 w-3.5"
                      />
                      {a.title}
                    </label>
                  );
                })}
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                {picked.size === 0 ? (
                  <span className="text-destructive">Pick at least one assessment.</span>
                ) : pickedChanged ? (
                  <span className="text-amber-700 dark:text-amber-400">
                    Your choice isn&apos;t in the plan yet. Press Apply to all students to use it.
                  </span>
                ) : (
                  <span className="text-muted-foreground">
                    The plan uses {chosenSet.size} of {allIds.length}. Unticked ones keep their marks but still count in the totals.
                  </span>
                )}
                <Button
                  size="sm"
                  className="ml-auto"
                  disabled={!pickedChanged || picked.size === 0}
                  onClick={() => (editedStudents.length > 0 ? setApplyAskOpen(true) : applyPicked(false))}
                >
                  Apply to all students
                </Button>
              </div>
            </div>

            <p className="text-xs text-muted-foreground">{METHODS[method].help}</p>
            {!applyBestOf && (bestOf.quiz || bestOf.assignment) && (
              <p className="text-xs text-amber-700 dark:text-amber-400">
                Best-of is on for this class. With it off here, extra marks on a quiz or assignment that doesn&apos;t count
                won&apos;t change the student&apos;s real total.
              </p>
            )}
            <p className="text-xs text-muted-foreground">
              Absent or missing marks never get extra marks. Marks never go above the maximum. Nothing is saved until you
              press Update marks.
            </p>

            {plan && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="rounded-full bg-primary/10 px-2.5 py-1 font-medium">
                    New class average: {formatWeight(newAvg)} / {formatWeight(possible)} ({formatWeight((newAvg / possible) * 100)}%)
                  </span>
                  <span className="rounded-full bg-muted px-2.5 py-1">
                    {changes.length} mark{changes.length === 1 ? "" : "s"} for {changedStudents} student{changedStudents === 1 ? "" : "s"}
                  </span>
                  {editCount > 0 && (
                    <span className="rounded-full bg-muted px-2.5 py-1">
                      {editCount} edited by hand
                    </span>
                  )}
                  {!plan.reachable && (
                    <span className="text-xs text-amber-700 dark:text-amber-400">
                      The target can&apos;t be reached with this method (students can&apos;t go past full marks). This is the closest it gets.
                    </span>
                  )}
                  <label className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
                    <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} className="h-3.5 w-3.5" />
                    Show students with no change
                  </label>
                </div>

                <div className="tams-table-wrap">
                  <table className="tams-table">
                    <thead>
                      <tr>
                        <th className="w-8"></th>
                        <th>Roll number</th>
                        <th>Student</th>
                        <th className="tams-numeral">Now</th>
                        <th className="tams-numeral">After</th>
                        <th className="tams-numeral">Extra</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rowsShown.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="py-6 text-center text-muted-foreground">
                            No student gets extra marks with these settings.
                          </td>
                        </tr>
                      ) : (
                        rowsShown.map((r) => {
                          const isOpen = expanded === r.roll;
                          const off = Math.abs(r.after - r.planned) > 0.05 && r.edited;
                          return (
                            <Fragment key={r.roll}>
                              <tr className="cursor-pointer hover:bg-muted/50" onClick={() => setExpanded(isOpen ? null : r.roll)}>
                                <td className="text-muted-foreground">{isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}</td>
                                <td className="whitespace-nowrap">{r.roll}</td>
                                <td>
                                  {r.name}
                                  {r.edited && <span className="ml-2 rounded-full bg-muted px-2 py-0.5 text-[10px]">edited</span>}
                                </td>
                                <td className="tams-numeral">{formatWeight(r.current)}</td>
                                <td className="tams-numeral font-medium">{formatWeight(r.after)}</td>
                                <td className="tams-numeral text-primary">+{formatWeight(r.after - r.current)}</td>
                              </tr>
                              {isOpen && (
                                <tr className="bg-muted/30">
                                  <td colSpan={6}>
                                    <div className="space-y-2 py-1">
                                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                                        <span>
                                          Change any new mark and the rest of {r.name}&apos;s extra marks re-balance to keep the plan of +
                                          {formatWeight(r.planned - r.current)}.
                                        </span>
                                        {r.edited && (
                                          <button
                                            type="button"
                                            onClick={() => resetStudent(r.roll)}
                                            className="inline-flex items-center gap-1 rounded px-2 py-1 hover:bg-muted hover:text-foreground"
                                          >
                                            <RotateCcw className="h-3 w-3" /> Reset to suggested
                                          </button>
                                        )}
                                      </div>
                                      {off && (
                                        <p className="text-xs text-amber-700 dark:text-amber-400">
                                          With your edits this student ends at {formatWeight(r.after)} instead of the planned {formatWeight(r.planned)}.
                                        </p>
                                      )}
                                      {r.items.length === 0 ? (
                                        <p className="text-xs text-muted-foreground">No marks that can get extra marks.</p>
                                      ) : (
                                        <table className="tams-table">
                                          <colgroup>
                                            <col />
                                            <col style={{ width: "18%" }} />
                                            <col style={{ width: "22%" }} />
                                            <col style={{ width: "14%" }} />
                                          </colgroup>
                                          <thead>
                                            <tr>
                                              <th>Assessment</th>
                                              <th className="tams-numeral">Original</th>
                                              <th className="tams-numeral">New</th>
                                              <th className="tams-numeral">Max</th>
                                            </tr>
                                          </thead>
                                          <tbody>
                                            {r.items.map((i) => {
                                              const a = byId.get(i.id);
                                              const key = `${r.roll}:${i.id}`;
                                              const value = r.values.get(i.id) ?? i.original;
                                              const isHand = activeEdits.get(r.roll)?.has(i.id);
                                              return (
                                                <tr key={i.id}>
                                                  <td>{a?.title}</td>
                                                  <td className="tams-numeral">{formatWeight(i.original)}</td>
                                                  <td className="tams-numeral">
                                                    <Input
                                                      type="number"
                                                      inputMode="decimal"
                                                      step="any"
                                                      min={i.original}
                                                      max={a?.total}
                                                      value={drafts[key] ?? String(value)}
                                                      onChange={(e) => setDrafts((d) => ({ ...d, [key]: e.target.value }))}
                                                      onBlur={() => commitEdit(r.roll, i.id, i.original)}
                                                      onKeyDown={(e) => {
                                                        if (e.key === "Enter") {
                                                          e.preventDefault();
                                                          e.currentTarget.blur();
                                                        }
                                                      }}
                                                      onWheel={(e) => e.currentTarget.blur()}
                                                      onClick={(e) => e.stopPropagation()}
                                                      aria-label={`New mark for ${r.name}, ${a?.title}`}
                                                      aria-invalid={!!fieldErrors[key]}
                                                      className={cn(
                                                        "ml-auto h-8 w-24 text-right font-mono",
                                                        isHand && "border-primary",
                                                        value > i.original && "text-primary"
                                                      )}
                                                    />
                                                    {fieldErrors[key] && <span className="mt-0.5 block text-xs text-destructive">{fieldErrors[key]}</span>}
                                                  </td>
                                                  <td className="tams-numeral text-muted-foreground">{a?.total}</td>
                                                </tr>
                                              );
                                            })}
                                          </tbody>
                                        </table>
                                      )}
                                    </div>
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

                <div className="flex flex-wrap items-center justify-end gap-2">
                  <p className="mr-auto text-xs text-muted-foreground">
                    {pickedChanged
                      ? "Apply your choice of assessments first."
                      : "This is only a plan. The real marks don't change until you update them."}
                  </p>
                  <Button
                    variant="outline"
                    onClick={() => {
                      setHandEdits(new Map());
                      setFieldErrors({});
                    }}
                    disabled={editCount === 0}
                  >
                    Reset edits
                  </Button>
                  <Button onClick={() => setConfirmOpen(true)} disabled={changes.length === 0 || saving || pickedChanged}>
                    Update marks…
                  </Button>
                </div>
              </div>
            )}
          </>
        )}

        {/* "Apply to all students" when some students were edited by hand */}
        <AlertDialog open={applyAskOpen} onOpenChange={setApplyAskOpen}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Keep the marks you changed by hand?</AlertDialogTitle>
              <AlertDialogDescription>
                You typed in new marks yourself for {editedStudents.length} student{editedStudents.length === 1 ? "" : "s"}.
                Keep them and re-plan everyone else, or replace them with the new plan too?
              </AlertDialogDescription>
            </AlertDialogHeader>
            <ul className="max-h-60 space-y-1 overflow-y-auto rounded-md border p-2 text-sm">
              {editedStudents.map((st) => (
                <li key={st.roll}>
                  <span className="font-medium">{st.name}</span> <span className="text-muted-foreground">({st.roll})</span>:{" "}
                  {st.items.map((it, n) => (
                    <span key={it.id} className={it.dropped ? "text-muted-foreground line-through" : undefined}>
                      {n > 0 && ", "}
                      {it.title}
                    </span>
                  ))}
                </li>
              ))}
            </ul>
            {editedStudents.some((st) => st.items.some((it) => it.dropped)) && (
              <p className="text-xs text-muted-foreground">
                Crossed out: assessments you unticked. Those edits are removed either way.
              </p>
            )}
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <Button variant="outline" onClick={() => applyPicked(false)}>
                Replace with new plan
              </Button>
              <Button onClick={() => applyPicked(true)}>Keep my edits</Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        {/* step 1: confirm what will change */}
        <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Update the real marks?</AlertDialogTitle>
              <AlertDialogDescription>
                This changes {changes.length} mark{changes.length === 1 ? "" : "s"} for {changedStudents} student
                {changedStudents === 1 ? "" : "s"} in {classLabel}. The class average for{" "}
                {CATEGORY_LABELS[cat]?.toLowerCase()} becomes {formatWeight(newAvg)} / {formatWeight(possible)}. Students will
                see their new marks and get a &quot;New marks&quot; notice. The next sync also sends them to the Google Sheet.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <Button
                onClick={() => {
                  setConfirmOpen(false);
                  setPassword("");
                  setPasswordError("");
                  setStale(false);
                  setPasswordOpen(true);
                }}
              >
                Continue
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        {/* step 2: password */}
        <Dialog
          open={passwordOpen}
          onOpenChange={(o) => {
            if (saving) return; // can't close while it's saving
            setPasswordOpen(o);
            if (!o) {
              setPassword("");
              setPasswordError("");
            }
          }}
        >
          <DialogContent className="sm:max-w-sm">
            <DialogHeader>
              <DialogTitle>Confirm it&apos;s you</DialogTitle>
              <DialogDescription>Enter your TAMS password to update {changes.length} marks.</DialogDescription>
            </DialogHeader>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                submit();
              }}
              className="space-y-3"
            >
              <Input
                type="password"
                autoComplete="current-password"
                autoFocus
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (passwordError && !stale) setPasswordError("");
                }}
                disabled={saving || lockLeft > 0 || stale}
                placeholder="Your password"
                aria-label="Your password"
                aria-invalid={!!passwordError}
              />
              {lockLeft > 0 ? (
                <p className="text-xs text-destructive">Too many wrong tries. Try again in {lockLeft}s.</p>
              ) : (
                passwordError && <p className="text-xs text-destructive">{passwordError}</p>
              )}
              <div className="flex justify-end gap-2">
                {stale ? (
                  <Button type="button" onClick={() => window.location.reload()}>
                    Reload page
                  </Button>
                ) : (
                  <>
                    <Button type="button" variant="outline" disabled={saving} onClick={() => setPasswordOpen(false)}>
                      Cancel
                    </Button>
                    <Button type="submit" disabled={saving || !password || lockLeft > 0}>
                      {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                      {saving ? "Updating…" : "Verify and update"}
                    </Button>
                  </>
                )}
              </div>
            </form>
          </DialogContent>
        </Dialog>
      </CardContent>
    </Card>
  );
}
