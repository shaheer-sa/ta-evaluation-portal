"use client";

import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ChevronDown, ChevronRight, Download, Loader2, Plus, RotateCcw, Upload, X } from "lucide-react";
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
import {
  buildPlan,
  totalsNow,
  worth,
  type CurveAssessment,
  type CurveMethod,
  type CurveScores,
  type PlanItem,
} from "@/lib/grading/curve";
import type { BestOfSettings } from "@/lib/grading/analytics-rank";
import type { AssessmentPerformance, MarkEntry, RankedPerformance } from "./performance-table";

const CATEGORY_LABELS: Record<string, string> = {
  overall: "Overall (all of the below)",
  quiz: "Quizzes",
  assignment: "Assignments",
  cp: "Class Participation",
  project: "Project",
};
const SINGULAR: Record<string, string> = { quiz: "quiz", assignment: "assignment", cp: "class participation" };
const NEW_TITLE: Record<string, string> = { quiz: "Bonus Quiz", assignment: "Bonus Assignment", cp: "Bonus Class Participation" };
// planning assessments get ids like "__planning__1" (plan files from before used "__planning__")
const EXTRA_PREFIX = "__planning__";
const isExtraId = (id: string) => id.startsWith(EXTRA_PREFIX);
const MAX_EXTRAS = 10;

const METHODS: Record<CurveMethod, { label: string; help: string }> = {
  fair: {
    label: "Close the gap (keeps ranking)",
    help: "Recommended. Each student gets the same share of the marks they're missing, so the lowest gain the most. Nobody passes a student who was ahead of them.",
  },
  flat: {
    label: "Same bonus for everyone",
    help: "Every student it applies to gets the same extra absolutes, unless a limit stops them.",
  },
  scale: {
    label: "Scale up",
    help: "Totals are multiplied by the same factor, unless a limit stops them. Higher scorers gain more.",
  },
};

const PLAN_KIND = "tams-curve-plan";
const PLAN_VERSION = 2;
const MAX_PLAN_FILE = 512 * 1024;

// a short fingerprint of marks, to tell if they changed since a plan was saved
function fingerprint(lines: string[]) {
  let h = 5381;
  for (const ch of lines.sort().join("\n")) h = ((h * 33) ^ ch.charCodeAt(0)) >>> 0;
  return h.toString(36);
}

const RAISE_KEY = "tams:curve-raise-limit";
const MAX_WRONG = 5;
const LOCK_SECONDS = 60;

type Change = { roll: string; assessmentId: string; from: number; to: number };
type Extra = { id: string; title: string; totalText: string; weightText: string };

const selectClass =
  "h-9 w-full rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const num = (v: string) => (v.trim() === "" ? null : Number(v));
const round4 = (v: number) => Math.round(v * 10000) / 10000;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** one numbered part of the planner */
function Step({ n, title, hint, aside, children }: { n: number; title: string; hint?: ReactNode; aside?: ReactNode; children: ReactNode }) {
  return (
    <Card data-edge>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex min-w-0 items-start gap-3">
            <span
              className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary"
              aria-hidden="true"
            >
              {n}
            </span>
            <div className="min-w-0">
              <h2 className="text-base font-semibold">{title}</h2>
              {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
            </div>
          </div>
          {aside}
        </div>
        {children}
      </CardContent>
    </Card>
  );
}

export function CurvePlanner({
  scId,
  classLabel,
  students,
  assessments,
  marks,
  bestOf,
  categoryTotals,
}: {
  scId: string;
  classLabel: string;
  students: RankedPerformance[];
  assessments: AssessmentPerformance[];
  marks: MarkEntry[];
  bestOf: BestOfSettings;
  // a total weight shared by every quiz / assignment, when the class uses one
  categoryTotals: { quiz: number | null; assignment: number | null };
}) {
  const router = useRouter();

  // ── settings
  const marked = useMemo(() => assessments.filter((a) => a.graded > 0 && a.total_marks > 0), [assessments]);
  const types = useMemo(
    () => ["quiz", "assignment", "cp", "project"].filter((t) => marked.some((a) => a.type === t)),
    [marked]
  );
  const [category, setCategory] = useState<string>("quiz");
  const cat = category === "overall" || types.includes(category) ? category : types[0] || "overall";
  const [target, setTarget] = useState("");
  const [method, setMethod] = useState<CurveMethod>("fair");
  const [goal, setGoal] = useState<"target" | "fixed">("target");
  const [fixedText, setFixedText] = useState("");
  const [includeAbove, setIncludeAbove] = useState(false);
  const [step, setStep] = useState(0.5);
  const [bufferText, setBufferText] = useState("5");
  // the most one existing assessment can gain, % of its total (empty = no limit)
  const [raiseText, setRaiseText] = useState("25");
  // the limit is one setting for every class: remember it on this device
  const raiseLoaded = useRef(false);
  useEffect(() => {
    try {
      const saved = localStorage.getItem(RAISE_KEY);
      if (saved !== null && saved.length <= 10) setRaiseText(saved);
    } catch {
      // storage blocked: keep the default
    }
    raiseLoaded.current = true;
  }, []);
  useEffect(() => {
    if (!raiseLoaded.current) return;
    const v = num(raiseText.replace(/%\s*$/, ""));
    if (v !== null && !(Number.isFinite(v) && v > 0 && v <= 100)) return; // don't remember a typo
    try {
      localStorage.setItem(RAISE_KEY, raiseText.trim());
    } catch {
      // ignore
    }
  }, [raiseText]);
  const [showAll, setShowAll] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [limitsOpen, setLimitsOpen] = useState(false);
  const fixedMode = method === "flat" && goal === "fixed";

  // planning assessments (added only for the plan, created when the plan is saved)
  const canAddExtra = ["quiz", "assignment", "cp"].includes(cat);
  const [extras, setExtras] = useState<Extra[]>([]);
  const nextExtraNo = useRef(1);

  // best-of used only for planning: starts at the class's real setting and is never saved
  const realK = { quiz: bestOf.quiz ?? null, assignment: bestOf.assignment ?? null };
  const [planKText, setPlanKText] = useState({
    quiz: realK.quiz ? String(realK.quiz) : "",
    assignment: realK.assignment ? String(realK.assignment) : "",
  });

  const typeAll = useMemo(() => assessments.filter((a) => a.type === cat), [assessments, cat]);
  const autoTotal = cat === "quiz" ? categoryTotals.quiz : cat === "assignment" ? categoryTotals.assignment : null;
  const typicalWeight = useMemo(() => {
    const ws = typeAll.map((a) => Number(a.weight) || 0).filter((w) => w > 0).sort((a, b) => a - b);
    return ws.length ? ws[Math.floor(ws.length / 2)] : 1;
  }, [typeAll]);

  // each planning assessment: its title (a free default when left empty), numbers and problems
  const extraInfo = useMemo(() => {
    const existingTitles = new Set(assessments.map((a) => a.title.trim().toLowerCase()));
    const base = NEW_TITLE[cat] || "Bonus";
    const used: string[] = [];
    return extras.map((e) => {
      const typed = e.title.trim().slice(0, 100);
      let title = typed;
      if (!title) {
        // "Bonus Quiz", then "Bonus Quiz 2", ... skipping titles the class already has
        for (let n = 1; ; n++) {
          title = n === 1 ? base : `${base} ${n}`;
          if (!existingTitles.has(title.toLowerCase()) && !used.includes(title.toLowerCase())) break;
        }
      }
      const total = num(e.totalText);
      const ownWeight = num(e.weightText) ?? typicalWeight;
      const error =
        total === null || !Number.isFinite(total) || total <= 0 || total > 1000
          ? "Out of must be a number between 1 and 1000."
          : !autoTotal && (!Number.isFinite(ownWeight) || ownWeight <= 0 || ownWeight > 100)
            ? "Weight must be more than 0 and at most 100."
            : existingTitles.has(title.toLowerCase())
              ? `This class already has an assessment called "${title}".`
              : used.includes(title.toLowerCase())
                ? "Two new assessments can't have the same title."
                : null;
      used.push(title.toLowerCase());
      return { ...e, cleanTitle: title, total: total ?? 0, ownWeight, error };
    });
  }, [extras, assessments, cat, autoTotal, typicalWeight]);
  const extrasHaveError = canAddExtra && extraInfo.some((e) => e.error);
  const extrasActive = canAddExtra && extras.length > 0 && !extrasHaveError;
  const newCount = extrasActive ? extras.length : 0;

  // ── planning best-of: how many of each type count (null = all of them)
  const countOfType = (t: string, withNew: boolean) => assessments.filter((a) => a.type === t).length + (withNew && t === cat ? newCount : 0);
  const planKInfo = (["quiz", "assignment"] as const).map((t) => {
    const text = planKText[t].trim();
    const count = countOfType(t, extrasActive);
    if (text === "") return { t, k: null as number | null, error: "", count };
    const k = Number(text);
    if (!Number.isInteger(k) || k < 1) return { t, k: null, error: "Enter a whole number, 1 or more.", count };
    return { t, k: k >= count ? null : k, error: "", count }; // more than there are: all count
  });
  const planKQuiz = planKInfo[0].k;
  const planKAssignment = planKInfo[1].k;
  const planKError = planKInfo.some((x) => x.error);
  const planK = useMemo(() => ({ quiz: planKQuiz, assignment: planKAssignment }), [planKQuiz, planKAssignment]);

  // weights the way the database works them out: classes that share a total split it over the ones that count
  const share = (W: number, k: number | null, count: number) => round4(W / (k && k < count ? k : count));
  const weightFor = (type: string, ownWeight: number, withNew: boolean) => {
    const W = type === "quiz" ? categoryTotals.quiz : type === "assignment" ? categoryTotals.assignment : null;
    if (!W) return ownWeight;
    return share(W, type === "quiz" ? planK.quiz : planK.assignment, countOfType(type, withNew));
  };
  const typeK = cat === "quiz" ? planK.quiz : cat === "assignment" ? planK.assignment : null;
  const realKCat = cat === "quiz" ? realK.quiz : cat === "assignment" ? realK.assignment : null;
  const autoNewWeight = autoTotal ? share(autoTotal, typeK, typeAll.length + Math.max(1, extras.length)) : 0;
  const realAutoWeight = autoTotal ? share(autoTotal, realKCat, typeAll.length + Math.max(1, extras.length)) : 0;
  const planWeightOf = (e: { ownWeight: number }) => (autoTotal ? autoNewWeight : e.ownWeight);
  const realWeightOf = (e: { ownWeight: number }) => (autoTotal ? realAutoWeight : e.ownWeight);

  // ── data in the planner's shape (oldest first; weights before anything is added)
  const existing: CurveAssessment[] = useMemo(() => {
    const list = marked
      .filter((a) => (cat === "overall" ? types.includes(a.type) : a.type === cat))
      .map((a) => ({
        id: a.id,
        title: a.title,
        type: a.type,
        total: Number(a.total_marks),
        weight: weightFor(a.type, Number(a.weight) || 0, false),
        age: String(a.created_at),
      }));
    list.sort((x, y) => x.age.localeCompare(y.age) || x.id.localeCompare(y.id));
    return list.map((a) => ({ id: a.id, title: a.title, type: a.type, total: a.total, weight: a.weight }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [marked, cat, types, planK, categoryTotals, assessments]);
  const scores: CurveScores = useMemo(() => {
    const out: CurveScores = new Map();
    for (const m of marks) {
      if (!out.has(m.roll_number)) out.set(m.roll_number, new Map());
      out.get(m.roll_number)!.set(m.assessment_id, m.score === null ? null : Number(m.score));
    }
    return out;
  }, [marks]);
  const people = useMemo(
    () => students.filter((s) => s.graded > 0).map((s) => ({ roll: s.roll_number, name: s.full_name })),
    [students]
  );
  const planExtras = useMemo(
    () =>
      extrasActive
        ? extraInfo.map((e) => ({ id: e.id, title: e.cleanTitle, type: cat, total: e.total, weight: planWeightOf(e) }))
        : [],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [extrasActive, extraInfo, cat, autoNewWeight, autoTotal]
  );
  const weightAfter = useMemo(() => {
    if (planExtras.length === 0) return undefined;
    return (a: CurveAssessment) => {
      const own = Number(assessments.find((x) => x.id === a.id)?.weight) || a.weight;
      return weightFor(a.type, own, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planExtras, assessments, planK, categoryTotals]);

  const nowOf = useMemo(() => totalsNow(people, scores, existing, planK), [people, scores, existing, planK]);
  const currentAvg = people.length ? [...nowOf.values()].reduce((s, v) => s + v, 0) / people.length : 0;
  const planPossible = useMemo(
    () =>
      worth(
        [
          ...existing.map((a) => ({ type: a.type, weight: weightAfter ? weightAfter(a) : a.weight })),
          ...planExtras.map((e) => ({ type: e.type, weight: e.weight })),
        ],
        planK
      ),
    [existing, weightAfter, planExtras, planK]
  );
  const currentPct = planPossible > 0 ? (currentAvg / planPossible) * 100 : 0;
  // does the plan's best-of differ from the class's real one (for the types in this plan)?
  const bestOfDiffers = planKInfo.some(
    (x) =>
      (cat === "overall" ? types.includes(x.t) : cat === x.t) &&
      (x.k ?? null) !== (realK[x.t] && realK[x.t]! < x.count ? realK[x.t] : null)
  );

  // ── inputs
  const targetNum = num(target);
  const targetError = fixedMode
    ? null
    : targetNum === null
      ? null
      : !Number.isFinite(targetNum) || targetNum <= 0 || targetNum > 100
        ? "Enter a percentage between 1 and 100."
        : targetNum <= currentPct
          ? `The class is already at ${formatWeight(currentPct)}%. Pick a higher target.`
          : null;
  const fixedNum = num(fixedText);
  const fixedError = !fixedMode
    ? null
    : fixedNum === null
      ? null
      : !Number.isFinite(fixedNum) || fixedNum <= 0 || fixedNum > planPossible
        ? `Enter a bonus between 0 and ${formatWeight(planPossible)} absolutes.`
        : null;
  const bufferNum = num(bufferText) ?? 0;
  const bufferError = !Number.isFinite(bufferNum) || bufferNum < 0 || bufferNum > 1000 ? "Enter 0 or more." : null;
  const raiseNum = num(raiseText.replace(/%\s*$/, ""));
  const raiseError = raiseNum !== null && (!Number.isFinite(raiseNum) || raiseNum <= 0 || raiseNum > 100) ? "Enter a % from 1 to 100, or leave it empty for no limit." : null;
  const limitsError = !!bufferError || !!raiseError || planKError;

  // ── which assessments get extra marks. `chosen` is what the plan uses; `picked` is
  // the TA's ticks, used once they press "Apply to all students". Reset per category.
  const existingIds = useMemo(() => existing.map((a) => a.id), [existing]);
  const existingKey = existingIds.join(",");
  // kept as the UNticked ones, so everything (and a newly added planning one) starts ticked
  const [chosenOff, setChosenOff] = useState<Set<string>>(new Set());
  const [pickedOff, setPickedOff] = useState<Set<string>>(new Set());
  // a plan being restored brings its own ticks: use them instead of the reset below
  const restoreOffRef = useRef<Set<string> | null>(null);
  useEffect(() => {
    const off = restoreOffRef.current ?? new Set<string>();
    restoreOffRef.current = null;
    setChosenOff(new Set(off));
    setPickedOff(new Set(off));
  }, [cat, existingKey]);
  const extraIds = useMemo(() => (extrasActive ? extras.map((e) => e.id) : []), [extrasActive, extras]);
  const allIds = useMemo(() => [...existingIds, ...extraIds], [existingIds, extraIds]);
  const chosenSet = useMemo(() => new Set(allIds.filter((id) => !chosenOff.has(id))), [allIds, chosenOff]);
  const picked = useMemo(() => new Set(allIds.filter((id) => !pickedOff.has(id))), [allIds, pickedOff]);
  const pickedChanged = picked.size !== chosenSet.size || [...picked].some((id) => !chosenSet.has(id));

  const ready =
    people.length > 0 &&
    planPossible > 0 &&
    !limitsError &&
    !extrasHaveError &&
    (fixedMode ? fixedNum !== null && !fixedError : targetNum !== null && !targetError);

  const plan = useMemo(() => {
    if (!ready) return null;
    return buildPlan(
      people,
      scores,
      { existing, bestOf: planK, allowed: chosenSet, extras: planExtras, weightAfter },
      {
        method,
        targetPct: fixedMode ? 0 : (targetNum ?? 0),
        includeAbove: fixedMode ? true : includeAbove,
        step,
        fixedBonus: fixedMode ? fixedNum : null,
        buffer: bufferNum,
        maxRaisePct: raiseNum,
      }
    );
  }, [ready, people, scores, existing, planK, chosenSet, planExtras, weightAfter, method, fixedMode, targetNum, includeAbove, step, fixedNum, bufferNum, raiseNum]);

  // ── marks typed in by hand: roll -> assessment -> value. Kept when settings change
  // (the rest re-balances around them) until the TA resets them.
  const [handEdits, setHandEdits] = useState<Map<string, Map<string, number>>>(new Map());
  const titleOf = useMemo(() => {
    const m = new Map(existing.map((a) => [a.id, a.title]));
    for (const e of extraInfo) m.set(e.id, `${e.cleanTitle} (new)`);
    return m;
  }, [existing, extraInfo]);
  const totalOfId = useMemo(() => {
    const m = new Map(existing.map((a) => [a.id, a.total]));
    for (const e of extraInfo) if (e.total > 0) m.set(e.id, e.total);
    return m;
  }, [existing, extraInfo]);
  const activeEdits = useMemo(() => {
    const out = new Map<string, Map<string, number>>();
    for (const [roll, m] of handEdits) {
      const kept = new Map([...m].filter(([id]) => chosenSet.has(id) && (!isExtraId(id) || extrasActive) && titleOf.has(id)));
      if (kept.size > 0) out.set(roll, kept);
    }
    return out;
  }, [handEdits, chosenSet, extrasActive, titleOf]);
  const editCount = [...activeEdits.values()].reduce((s, m) => s + m.size, 0);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  function resetAll() {
    setHandEdits(new Map());
    setDrafts({});
    setFieldErrors({});
  }

  // final marks per student (the plan, re-balanced around any hand edits)
  const finalRows = useMemo(() => {
    if (!plan) return [];
    return plan.students.map((s) => {
      const locked = activeEdits.get(s.roll);
      const values =
        locked && locked.size > 0 ? plan.refit(s.roll, locked) : new Map(s.items.map((i) => [i.id, i.suggested]));
      for (const [id, v] of s.extraBase) if (!values.has(id)) values.set(id, v);
      return { ...s, values, after: plan.totalOf(s.roll, values), edited: !!locked && locked.size > 0 };
    });
  }, [plan, activeEdits]);

  const changes: Change[] = useMemo(
    () =>
      finalRows.flatMap((r) =>
        r.items
          .filter((i) => !i.isNew && i.original !== null && Math.abs((r.values.get(i.id) ?? i.original) - i.original) > 1e-9)
          .map((i) => ({ roll: r.roll, assessmentId: i.id, from: i.original as number, to: r.values.get(i.id) ?? (i.original as number) }))
      ),
    [finalRows]
  );
  const newMarkStudents = extrasActive ? finalRows.length : 0;
  const changedStudents = new Set([...changes.map((c) => c.roll), ...(newMarkStudents ? finalRows.map((r) => r.roll) : [])]).size;
  const newAvg = finalRows.length ? finalRows.reduce((s, r) => s + r.after, 0) / finalRows.length : currentAvg;
  const rowsShown = finalRows
    .filter((r) => showAll || extrasActive || Math.abs(r.after - r.current) > 1e-9)
    .sort((a, b) => a.current - b.current || a.roll.localeCompare(b.roll, undefined, { numeric: true }));
  const nothingToSave = changes.length === 0 && newMarkStudents === 0;

  function commitEdit(roll: string, item: PlanItem) {
    const key = `${roll}:${item.id}`;
    const raw = drafts[key];
    if (raw === undefined) return;
    setDrafts((d) => {
      const next = { ...d };
      delete next[key];
      return next;
    });
    // the TA's own marks only need to be real marks: the planner's limits (below-average,
    // top score, "total can't drop") are for its suggestions, not for what the TA decides
    const v = Number(raw);
    const max = totalOfId.get(item.id) ?? item.cap;
    const min = item.isNew ? 0 : (item.original ?? 0);
    let error = "";
    if (raw.trim() === "" || !Number.isFinite(v)) error = "Enter a number.";
    else if (v < min - 1e-9)
      error = item.isNew ? "Can't be below 0." : `Can't be below the original ${formatWeight(min)}. The planner only adds marks.`;
    else if (v > max + 1e-9) error = `Can't be above the max of ${formatWeight(max)}.`;
    setFieldErrors((e) => ({ ...e, [key]: error }));
    if (error) return;
    setHandEdits((prev) => {
      const next = new Map(prev);
      const mine = new Map(next.get(roll) || []);
      mine.set(item.id, round4(v));
      next.set(roll, mine);
      return next;
    });
  }

  function resetStudent(roll: string) {
    setHandEdits((prev) => {
      const next = new Map(prev);
      next.delete(roll);
      return next;
    });
    setFieldErrors((e) => Object.fromEntries(Object.entries(e).filter(([k]) => !k.startsWith(`${roll}:`))));
  }

  function addExtra() {
    if (extras.length >= MAX_EXTRAS) {
      toast.error(`You can add up to ${MAX_EXTRAS} planning assessments.`, { id: "curve-extra" });
      return;
    }
    const id = `${EXTRA_PREFIX}${nextExtraNo.current++}`;
    setExtras((list) => [...list, { id, title: "", totalText: "10", weightText: "" }]);
  }

  function updateExtra(id: string, patch: Partial<Extra>) {
    setExtras((list) => list.map((e) => (e.id === id ? { ...e, ...patch } : e)));
  }

  function removeExtra(id: string) {
    setExtras((list) => list.filter((e) => e.id !== id));
    setChosenOff((s) => new Set([...s].filter((x) => x !== id)));
    setPickedOff((s) => new Set([...s].filter((x) => x !== id)));
    setHandEdits((prev) => {
      const next = new Map<string, Map<string, number>>();
      for (const [roll, m] of prev) {
        const kept = new Map([...m].filter(([x]) => x !== id));
        if (kept.size > 0) next.set(roll, kept);
      }
      return next;
    });
  }

  // ── "Apply to all students": use the ticked assessments for everyone
  const [applyAskOpen, setApplyAskOpen] = useState(false);
  const editedStudents = useMemo(
    () =>
      [...activeEdits].map(([roll, m]) => ({
        roll,
        name: people.find((p) => p.roll === roll)?.name || roll,
        items: [...m.keys()].map((id) => ({ id, title: titleOf.get(id) || "", dropped: !picked.has(id) })),
      })),
    [activeEdits, people, titleOf, picked]
  );

  function applyPicked(keepEdits: boolean) {
    if (picked.size === 0) return;
    if (keepEdits) {
      setHandEdits((prev) => {
        const next = new Map<string, Map<string, number>>();
        for (const [roll, m] of prev) {
          const kept = new Map([...m].filter(([id]) => picked.has(id)));
          if (kept.size > 0) next.set(roll, kept);
        }
        return next;
      });
    } else {
      setHandEdits(new Map());
      setFieldErrors({});
    }
    setDrafts({});
    setChosenOff(new Set(pickedOff));
    setApplyAskOpen(false);
    toast.success(`Plan updated for all students using ${plural(picked.size, "assessment")}.`, { id: "curve-apply" });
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

  function requestBody() {
    let newAssessments = null;
    if (extrasActive && finalRows.length > 0) {
      // what the plan is based on, so the server can spot changes made since
      const typeIds = new Set(typeAll.map((a) => a.id));
      newAssessments = {
        type: cat,
        items: extraInfo.map((e) => ({
          title: e.cleanTitle,
          maxMarks: e.total,
          weight: realWeightOf(e),
          marks: finalRows.map((r) => ({ roll: r.roll, score: r.values.get(e.id) ?? r.extraBase.get(e.id) ?? 0 })),
        })),
        snapshot: {
          assessmentIds: [...typeIds],
          marks: marks
            .filter((m) => m.score !== null && typeIds.has(m.assessment_id))
            .map((m) => ({ roll: m.roll_number, assessmentId: m.assessment_id, score: Number(m.score) })),
        },
      };
    }
    return { scId, password, changes, newAssessments };
  }

  async function submit() {
    if (savingRef.current || lockLeft > 0 || !password || nothingToSave) return;
    savingRef.current = true;
    setSaving(true);
    setPasswordError("");
    try {
      const res = await fetch("/api/grading/curve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(requestBody()),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        const parts = [
          data.updated ? `raised ${plural(data.updated, "mark")}` : "",
          data.created ? `added ${plural(Number(data.created), "new assessment")}` : "",
        ].filter(Boolean);
        toast.success(`Saved: ${parts.join(" and ")}.`, { id: "curve" });
        setPasswordOpen(false);
        setPassword("");
        setWrong(0);
        setTarget("");
        setFixedText("");
        setExtras([]);
        setHandEdits(new Map());
        setChosenOff(new Set());
        setPickedOff(new Set());
        clearStored();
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
        setPasswordError(data.error || "Something changed since you made this plan. Reload the page.");
      } else if (res.status === 401) {
        setPasswordError("Your session has ended. Please sign in again.");
      } else {
        setPasswordError(data.error || "Couldn't save. Please try again.");
      }
    } catch {
      setPasswordError("Couldn't reach the server. Check your internet and try again. Nothing was changed.");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  // ── the plan as data: for Save plan files, and kept in this tab while you visit other pages
  const fileRef = useRef<HTMLInputElement>(null);
  const [importNote, setImportNote] = useState<string[] | null>(null);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const importingRef = useRef(false);
  const marksPrint = (category: string) => {
    const want = new Set(category === "overall" ? types : [category]);
    const ids = new Set(assessments.filter((a) => want.has(a.type)).map((a) => a.id));
    return fingerprint(marks.filter((m) => ids.has(m.assessment_id)).map((m) => `${m.roll_number}|${m.assessment_id}|${m.score ?? ""}`));
  };
  const printNow = useMemo(() => marksPrint(cat), [cat, marks, assessments, types]); // eslint-disable-line react-hooks/exhaustive-deps

  function planData() {
    return {
      kind: PLAN_KIND,
      version: PLAN_VERSION,
      savedAt: new Date().toISOString(),
      scId,
      classLabel,
      settings: { category: cat, method, goal, fixedText, target, includeAbove, step, bufferText, raiseText, planKText, showAll },
      off: [...chosenOff].filter((id) => allIds.includes(id)),
      extras: canAddExtra ? extras.map(({ id, title, totalText, weightText }) => ({ id, title, totalText, weightText })) : [],
      edits: [...handEdits].flatMap(([roll, m]) => [...m].map(([id, value]) => ({ roll, id, value }))),
      marks: printNow,
    };
  }

  const planSavedAt = useRef(0);
  function savePlan() {
    if (Date.now() - planSavedAt.current < 1500) return; // a double click gives one file
    planSavedAt.current = Date.now();
    const blob = new Blob([JSON.stringify(planData(), null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const d = new Date();
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    a.href = url;
    a.download = `tams-plan-${classLabel.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "") || "class"}-${day}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast.success("Plan saved as a file. Use Import plan to open it again.", { id: "curve-plan" });
  }

  /** puts a plan (from a file, or kept from earlier in this tab) back on screen; returns notes for the TA */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  function applyPlan(p: any): string[] {
    if (!p || p.kind !== PLAN_KIND) throw new Error("That file isn't a TAMS plan.");
    if (p.version !== 1 && p.version !== PLAN_VERSION) throw new Error("This plan was made by a different version of TAMS and can't be opened.");
    if (p.scId !== scId) {
      throw new Error(`This plan is for ${typeof p.classLabel === "string" ? p.classLabel : "another class"}. Open that class on Analytics to use it.`);
    }
    const st = p.settings || {};
    const str = (v: unknown, fallback: string) => (typeof v === "string" ? v.slice(0, 50) : fallback);
    const category = typeof st.category === "string" && (st.category === "overall" || types.includes(st.category)) ? st.category : null;
    if (!category) throw new Error("The assessments this plan was made for aren't in this class any more.");
    const notes: string[] = [];

    // settings
    setCategory(category);
    setMethod(typeof st.method === "string" && Object.prototype.hasOwnProperty.call(METHODS, st.method) ? st.method : "fair");
    setGoal(st.goal === "fixed" ? "fixed" : "target");
    setFixedText(str(st.fixedText, ""));
    setTarget(str(st.target, ""));
    setIncludeAbove(st.includeAbove === true);
    setStep([0.5, 1, 0.25, 0.01].includes(st.step) ? st.step : 0.5);
    setBufferText(str(st.bufferText, "5"));
    setRaiseText(str(st.raiseText, "25"));
    setPlanKText({ quiz: str(st.planKText?.quiz, ""), assignment: str(st.planKText?.assignment, "") });
    setShowAll(st.showAll === true);

    // planning assessments (version 1 plans had at most one, called "__planning__")
    const canExtra = ["quiz", "assignment", "cp"].includes(category);
    const renameOld = (id: unknown) => (p.version === 1 && id === EXTRA_PREFIX ? `${EXTRA_PREFIX}1` : id);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rawExtras: any[] = !canExtra ? [] : p.version === 1 ? (p.extra && typeof p.extra === "object" ? [{ ...p.extra, id: `${EXTRA_PREFIX}1` }] : []) : Array.isArray(p.extras) ? p.extras : [];
    const list: Extra[] = [];
    for (const e of rawExtras.slice(0, MAX_EXTRAS)) {
      if (!e || typeof e.id !== "string" || !/^__planning__\d{1,3}$/.test(e.id) || list.some((x) => x.id === e.id)) continue;
      list.push({ id: e.id, title: str(e.title, "").slice(0, 100), totalText: str(e.totalText, "10"), weightText: str(e.weightText, "") });
    }
    setExtras(list);
    nextExtraNo.current = Math.max(1, ...list.map((e) => Number(e.id.slice(EXTRA_PREFIX.length)) + 1));
    const extraSet = new Set(list.map((e) => e.id));

    // ticks
    const known = new Set([...assessments.map((a) => a.id), ...extraSet]);
    const rawOff: unknown[] = Array.isArray(p.off) ? p.off.map(renameOld) : [];
    const off = new Set<string>(rawOff.filter((id): id is string => typeof id === "string" && known.has(id)));
    if (off.size < rawOff.length) notes.push("Some assessments in the plan no longer exist and were left out.");
    if (category !== cat) restoreOffRef.current = off;
    setChosenOff(new Set(off));
    setPickedOff(new Set(off));

    // marks typed by hand: keep the ones that still make sense
    const rolls = new Set(people.map((x) => x.roll));
    const info = new Map(assessments.map((a) => [a.id, a]));
    const edits = new Map<string, Map<string, number>>();
    let dropped = 0;
    for (const raw of Array.isArray(p.edits) ? p.edits.slice(0, 20000) : []) {
      const id = renameOld(raw?.id);
      const v = Number(raw?.value);
      const ok =
        typeof raw?.roll === "string" &&
        rolls.has(raw.roll) &&
        typeof id === "string" &&
        Number.isFinite(v) &&
        (isExtraId(id)
          ? extraSet.has(id) && v >= 0 && v <= 1000
          : !!info.get(id) &&
            (scores.get(raw.roll)?.get(id) ?? null) !== null &&
            v >= (scores.get(raw.roll)?.get(id) as number) - 1e-9 &&
            v <= Number(info.get(id)!.total_marks) + 1e-9);
      if (!ok) {
        dropped++;
        continue;
      }
      if (!edits.has(raw.roll)) edits.set(raw.roll, new Map());
      edits.get(raw.roll)!.set(id, round4(v));
    }
    setHandEdits(edits);
    const existingTitles = new Set(assessments.map((a) => a.title.trim().toLowerCase()));
    const taken = list.filter((e) => e.title.trim() && existingTitles.has(e.title.trim().toLowerCase()));
    if (taken.length > 0) {
      notes.push(
        `${taken.map((e) => `"${e.title.trim()}"`).join(", ")} already ${taken.length === 1 ? "exists" : "exist"} in this class, so this plan may have been saved before. Check the marks, and rename or remove the new ${SINGULAR[category] || "assessment"} if you still need it.`
      );
    }
    if (dropped > 0) notes.push(`${plural(dropped, "mark")} you typed no longer fit (the student or mark changed) and ${dropped === 1 ? "was" : "were"} left out.`);
    if (p.marks !== marksPrint(category)) {
      notes.push("Marks in this class changed since this plan was made, so the suggestions were worked out again with the current marks. Check them before saving.");
    }
    setDrafts({});
    setFieldErrors({});
    setExpanded(null);
    return notes;
  }

  async function importPlan(file: File) {
    if (importingRef.current) return;
    importingRef.current = true;
    try {
      if (file.size > MAX_PLAN_FILE) throw new Error("That file is too big to be a TAMS plan.");
      let p: unknown;
      try {
        p = JSON.parse(await file.text());
      } catch {
        throw new Error("That file isn't a TAMS plan.");
      }
      const notes = applyPlan(p);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const when = new Date(typeof (p as any)?.savedAt === "string" ? (p as any).savedAt : "");
      setImportNote([Number.isNaN(when.getTime()) ? "Plan loaded." : `Plan from ${when.toLocaleString()} loaded.`, ...notes]);
      toast.success("Plan imported.", { id: "curve-plan" });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't open that plan.", { id: "curve-plan" });
    } finally {
      importingRef.current = false;
    }
  }

  // keep the plan in this tab, so leaving the page and coming back doesn't lose it
  const storeKey = `tams:curve-plan:${scId}`;
  const restored = useRef(false);
  function clearStored() {
    try {
      sessionStorage.removeItem(storeKey);
    } catch {
      // ignore
    }
  }
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(storeKey);
      if (raw && raw.length <= MAX_PLAN_FILE) {
        const notes = applyPlan(JSON.parse(raw));
        if (notes.length > 0) setImportNote(["Your plan from earlier was kept.", ...notes]);
      }
    } catch {
      clearStored(); // broken or out of date: start fresh
    }
    restored.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeKey]);
  // nothing worth keeping until the TA has started a plan
  const started = target.trim() !== "" || fixedText.trim() !== "" || extras.length > 0 || handEdits.size > 0 || chosenOff.size > 0;
  const stored = started ? JSON.stringify({ ...planData(), savedAt: "" }) : "";
  useEffect(() => {
    if (!restored.current) return;
    const t = setTimeout(() => {
      try {
        if (stored) sessionStorage.setItem(storeKey, stored);
        else sessionStorage.removeItem(storeKey);
      } catch {
        // storage full or blocked: the plan just isn't kept
      }
    }, 300);
    return () => clearTimeout(t);
  }, [stored, storeKey]);

  if (marked.length === 0) {
    return (
      <Card>
        <CardContent className="py-12 text-center text-muted-foreground">
          This class has no marks yet, so there&apos;s nothing to plan.
        </CardContent>
      </Card>
    );
  }

  const catLabel = CATEGORY_LABELS[cat]?.toLowerCase() ?? "";
  const limitSummary = [
    { 0.5: "Half marks", 1: "Whole marks", 0.25: "Quarter marks", 0.01: "2 decimals" }[step] ?? "Half marks",
    `${formatWeight(bufferNum)} under the top`,
    raiseNum ? `up to +${formatWeight(raiseNum)}% per assessment` : "no limit per assessment",
    bestOfDiffers ? "own best-of" : "class best-of",
  ].join(" · ");

  return (
    <div className="space-y-5">
      <input
        ref={fileRef}
        type="file"
        accept="application/json,.json"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = ""; // so the same file can be picked again
          if (!f) return;
          // don't throw away marks the TA typed without asking
          if (activeEdits.size > 0) setPendingFile(f);
          else importPlan(f);
        }}
      />

      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={savePlan} disabled={saving}>
          <Download className="mr-1 h-3.5 w-3.5" /> Save plan
        </Button>
        <Button size="sm" variant="outline" onClick={() => fileRef.current?.click()} disabled={saving}>
          <Upload className="mr-1 h-3.5 w-3.5" /> Import plan
        </Button>
        <span className="text-xs text-muted-foreground">Save this plan as a file to finish or use it later.</span>
      </div>
      {importNote && (
        <div role="status" className="flex items-start justify-between gap-2 rounded-lg border border-primary/30 bg-primary/5 p-3 text-xs">
          <ul className="space-y-0.5">
            {importNote.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
          <button type="button" onClick={() => setImportNote(null)} aria-label="Close" className="rounded p-0.5 hover:bg-muted">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* 1: what to raise, and by how much */}
      <Step
        n={1}
        title="Goal"
        hint={`The class average for ${catLabel} is now ${formatWeight(currentAvg)} / ${formatWeight(planPossible)} (${formatWeight(currentPct)}%).`}
      >
        <div className="grid gap-3 text-sm sm:grid-cols-2">
          <label className="space-y-1">
            <span className="text-xs text-muted-foreground">Category</span>
            <select value={cat} onChange={(e) => setCategory(e.target.value)} className={selectClass}>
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
            <select value={method} onChange={(e) => setMethod(e.target.value as CurveMethod)} className={selectClass}>
              {(Object.keys(METHODS) as CurveMethod[]).map((m) => (
                <option key={m} value={m}>
                  {METHODS[m].label}
                </option>
              ))}
            </select>
          </label>
          {method === "flat" && (
            <label className="space-y-1">
              <span className="text-xs text-muted-foreground">Bonus</span>
              <select value={goal} onChange={(e) => setGoal(e.target.value as "target" | "fixed")} className={selectClass}>
                <option value="target">Work it out from a target average</option>
                <option value="fixed">Give a set bonus to everyone</option>
              </select>
            </label>
          )}
          {fixedMode ? (
            <label className="space-y-1">
              <span className="text-xs text-muted-foreground">Bonus per student (absolutes, out of {formatWeight(planPossible)})</span>
              <Input
                type="number"
                inputMode="decimal"
                min={0}
                step="any"
                value={fixedText}
                onChange={(e) => setFixedText(e.target.value)}
                onWheel={(e) => e.currentTarget.blur()}
                placeholder="e.g. 1"
                aria-invalid={!!fixedError}
                className="h-9 w-28"
              />
              {fixedError && <span className="block text-xs text-destructive">{fixedError}</span>}
            </label>
          ) : (
            <label className="space-y-1">
              <span className="text-xs text-muted-foreground">Target class average</span>
              <div className="flex flex-wrap items-center gap-2">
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
                  <span className="text-xs text-muted-foreground">
                    = {formatWeight((targetNum / 100) * planPossible)} / {formatWeight(planPossible)}
                  </span>
                )}
              </div>
              {targetError && <span className="block text-xs text-destructive">{targetError}</span>}
            </label>
          )}
        </div>
        {!fixedMode && (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={includeAbove} onChange={(e) => setIncludeAbove(e.target.checked)} className="h-4 w-4" />
            Also give extra marks to students above the target
          </label>
        )}
        <p className="text-xs text-muted-foreground">{METHODS[method].help}</p>
      </Step>

      {/* 2: which assessments, plus planning ones */}
      <Step
        n={2}
        title="Assessments"
        hint="Tick the ones that can get extra marks. Unticked ones keep their marks but still count in the totals."
        aside={
          <div className="flex gap-1 text-xs">
            <button
              type="button"
              onClick={() => setPickedOff(new Set())}
              className="rounded px-2 py-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              Select all
            </button>
            <button
              type="button"
              onClick={() => setPickedOff(new Set(allIds))}
              className="rounded px-2 py-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              Clear
            </button>
          </div>
        }
      >
        <div className="flex flex-wrap gap-2">
          {allIds.map((id) => {
            const on = picked.has(id);
            return (
              <label
                key={id}
                className={cn(
                  "flex max-w-full cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-xs transition-colors",
                  on ? "border-primary bg-primary/10" : "text-muted-foreground hover:bg-muted/50",
                  isExtraId(id) && "border-dashed"
                )}
              >
                <input
                  type="checkbox"
                  checked={on}
                  onChange={(e) =>
                    setPickedOff((prev) => {
                      const next = new Set(prev);
                      if (e.target.checked) next.delete(id);
                      else next.add(id);
                      return next;
                    })
                  }
                  className="h-3.5 w-3.5 shrink-0"
                />
                <span className="truncate">{titleOf.get(id)}</span>
              </label>
            );
          })}
        </div>

        {canAddExtra && (
          <div className="space-y-2">
            {extraInfo.map((e, i) => (
              <div key={e.id} className="space-y-2 rounded-md border border-dashed p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium">
                    Planning {SINGULAR[cat]} {extras.length > 1 ? i + 1 : ""}
                  </span>
                  <button
                    type="button"
                    onClick={() => removeExtra(e.id)}
                    aria-label={`Remove ${e.cleanTitle}`}
                    className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    <X className="h-3 w-3" /> Remove
                  </button>
                </div>
                <div className="grid gap-3 text-sm sm:grid-cols-3">
                  <label className="space-y-1">
                    <span className="text-xs text-muted-foreground">Title</span>
                    <Input
                      value={e.title}
                      onChange={(ev) => updateExtra(e.id, { title: ev.target.value })}
                      placeholder={e.cleanTitle}
                      maxLength={100}
                      className="h-9"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-xs text-muted-foreground">Out of</span>
                    <Input
                      type="number"
                      inputMode="decimal"
                      min={1}
                      step="any"
                      value={e.totalText}
                      onChange={(ev) => updateExtra(e.id, { totalText: ev.target.value })}
                      onWheel={(ev) => ev.currentTarget.blur()}
                      className="h-9 w-28"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-xs text-muted-foreground">Weight (absolutes)</span>
                    {autoTotal ? (
                      <p className="flex min-h-9 items-center text-xs text-muted-foreground">
                        {formatWeight(autoNewWeight)} each in this plan (the class shares {formatWeight(autoTotal)} across all {catLabel}).
                      </p>
                    ) : (
                      <Input
                        type="number"
                        inputMode="decimal"
                        min={0}
                        step="any"
                        value={e.weightText}
                        onChange={(ev) => updateExtra(e.id, { weightText: ev.target.value })}
                        onWheel={(ev) => ev.currentTarget.blur()}
                        placeholder={formatWeight(typicalWeight)}
                        className="h-9 w-28"
                      />
                    )}
                  </label>
                </div>
                {e.error && <p className="text-xs text-destructive">{e.error}</p>}
              </div>
            ))}
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" size="sm" variant="outline" onClick={addExtra} disabled={extras.length >= MAX_EXTRAS}>
                <Plus className="mr-1 h-3.5 w-3.5" /> Add a planning {SINGULAR[cat]}
              </Button>
              <span className="text-xs text-muted-foreground">
                {extras.length > 0
                  ? "Every student gets a mark in each one, at least enough that their total doesn't drop. They're created only when you save."
                  : `Adds a ${SINGULAR[cat]} only for this plan. It's created when you save.`}
              </span>
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2 border-t pt-3 text-xs">
          {picked.size === 0 ? (
            <span className="text-destructive">Pick at least one assessment.</span>
          ) : pickedChanged ? (
            <span className="text-amber-700 dark:text-amber-400">Your choice isn&apos;t in the plan yet. Press Apply to all students to use it.</span>
          ) : (
            <span className="text-muted-foreground">The plan uses {chosenSet.size} of {allIds.length}.</span>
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
      </Step>

      {/* 3: limits, folded away unless needed */}
      <Step
        n={3}
        title="Limits"
        hint={limitSummary}
        aside={
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => setLimitsOpen((o) => !o)}
            aria-expanded={limitsOpen || limitsError}
            disabled={limitsError}
          >
            {limitsOpen || limitsError ? <ChevronDown className="mr-1 h-4 w-4" /> : <ChevronRight className="mr-1 h-4 w-4" />}
            {limitsOpen || limitsError ? "Hide" : "Change"}
          </Button>
        }
      >
        {(limitsOpen || limitsError) && (
          <>
            <div className="grid gap-3 text-sm sm:grid-cols-2">
              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">Round new marks to</span>
                <select value={step} onChange={(e) => setStep(Number(e.target.value))} className={selectClass}>
                  <option value={0.5}>Half marks (0.5)</option>
                  <option value={1}>Whole marks</option>
                  <option value={0.25}>Quarter marks (0.25)</option>
                  <option value={0.01}>2 decimals</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">Below-average students stay at least this many marks under the top score</span>
                <Input
                  type="number"
                  inputMode="decimal"
                  min={0}
                  step="any"
                  value={bufferText}
                  onChange={(e) => setBufferText(e.target.value)}
                  onWheel={(e) => e.currentTarget.blur()}
                  aria-invalid={!!bufferError}
                  className="h-9 w-28"
                />
                {bufferError && <span className="block text-xs text-destructive">{bufferError}</span>}
              </label>
              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">Most extra marks on one assessment (for every assessment)</span>
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    type="number"
                    inputMode="decimal"
                    min={1}
                    max={100}
                    step="any"
                    value={raiseText}
                    onChange={(e) => setRaiseText(e.target.value)}
                    onWheel={(e) => e.currentTarget.blur()}
                    placeholder="no limit"
                    aria-label="Most extra marks on one assessment, percent of its total"
                    aria-invalid={!!raiseError}
                    className="h-9 w-24"
                  />
                  <span className="text-xs text-muted-foreground">% of its total (25% of 35 = +8.75 at most)</span>
                </div>
                {raiseError && <span className="block text-xs text-destructive">{raiseError}</span>}
              </label>
              {planKInfo
                .filter((x) => (cat === "overall" ? types.includes(x.t) : cat === x.t))
                .map((x) => {
                  const real = realK[x.t];
                  return (
                    <label key={x.t} className="space-y-1">
                      <span className="text-xs text-muted-foreground">
                        Best-of for planning: {CATEGORY_LABELS[x.t].toLowerCase()} (class setting: {real ? `best ${real}` : "all count"})
                      </span>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-muted-foreground">Best</span>
                        <Input
                          type="number"
                          inputMode="numeric"
                          min={1}
                          step={1}
                          value={planKText[x.t]}
                          onChange={(e) => setPlanKText((p) => ({ ...p, [x.t]: e.target.value }))}
                          onWheel={(e) => e.currentTarget.blur()}
                          placeholder="all"
                          aria-label={`Best-of for planning, ${CATEGORY_LABELS[x.t].toLowerCase()}`}
                          aria-invalid={!!x.error}
                          className="h-9 w-20"
                        />
                        <span className="text-xs text-muted-foreground">
                          of {x.count}
                          {extrasActive && cat === x.t ? " (with the new ones)" : ""}
                          {x.k === null && planKText[x.t].trim() !== "" && !x.error ? " · all count" : ""}
                        </span>
                      </div>
                      {x.error ? (
                        <span className="block text-xs text-destructive">{x.error}</span>
                      ) : (
                        <span className="block text-xs text-muted-foreground">Only for this plan. The class setting doesn&apos;t change.</span>
                      )}
                    </label>
                  );
                })}
            </div>
            <p className="text-xs text-muted-foreground">
              Absent or missing marks never get extra marks. Quizzes dropped by best-of can get extra marks and may then count.
              Nobody passes the top score on an assessment unless the student with the top score gets more too. Below-average
              students never get full marks. Marks you type yourself only have to be between the original and the max.
            </p>
          </>
        )}
      </Step>

      {/* 4: the result */}
      <Step n={4} title="Result" hint="This is only a plan. The real marks don't change until you save them.">
        {!plan ? (
          <p className="rounded-lg bg-muted/50 p-4 text-center text-sm text-muted-foreground">
            {fixedMode ? "Enter a bonus in Goal to see the plan." : "Enter a target average in Goal to see the plan."}
          </p>
        ) : (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {[
                { label: "Average now", value: `${formatWeight(currentAvg)} (${formatWeight(currentPct)}%)` },
                { label: "Average after", value: `${formatWeight(newAvg)} (${formatWeight(planPossible ? (newAvg / planPossible) * 100 : 0)}%)` },
                { label: "Marks raised", value: String(changes.length) },
                { label: "Students changed", value: String(changedStudents) },
              ].map((t) => (
                <div key={t.label} className="rounded-lg border bg-muted/30 p-2.5">
                  <p className="text-[11px] uppercase tracking-wide text-muted-foreground">{t.label}</p>
                  <p className="tams-numeral text-sm font-semibold">{t.value}</p>
                </div>
              ))}
            </div>
            {method === "flat" && (
              <p className="text-xs text-muted-foreground">
                Bonus: +{formatWeight(plan.strength)} absolutes each{fixedMode ? "" : " (worked out from the target)"}.
              </p>
            )}
            {extrasActive && (
              <p className="text-xs text-muted-foreground">
                {plural(extras.length, "new assessment")} with a mark for {plural(newMarkStudents, "student")}.
              </p>
            )}
            {!plan.reachable && !fixedMode && (
              <p className="text-xs text-amber-700 dark:text-amber-400">The target can&apos;t be reached with these limits. This is the closest it gets.</p>
            )}
            {bestOfDiffers && (
              <p className="text-xs text-amber-700 dark:text-amber-400">
                This plan uses a different best-of from the class setting. &quot;Now&quot; and &quot;After&quot; follow the plan&apos;s
                best-of; students&apos; real totals follow the class setting until you change it on the Sections page.
              </p>
            )}

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <label className="flex items-center gap-2 text-muted-foreground">
                <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} className="h-3.5 w-3.5" />
                Show students with no change
              </label>
              {editCount > 0 && (
                <>
                  <span className="rounded-full bg-muted px-2 py-0.5">{editCount} edited by hand</span>
                  <button
                    type="button"
                    onClick={resetAll}
                    className="inline-flex items-center gap-1 rounded px-2 py-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    <RotateCcw className="h-3 w-3" /> Reset all to suggested
                  </button>
                </>
              )}
              <span className="text-muted-foreground sm:ml-auto">Tap a student to see or change their marks.</span>
            </div>

            <div className="tams-table-wrap">
              <table className="tams-table">
                <thead>
                  <tr>
                    <th className="w-6"></th>
                    <th>Student</th>
                    <th className="tams-numeral hidden sm:table-cell">Now</th>
                    <th className="tams-numeral">After</th>
                    <th className="tams-numeral hidden sm:table-cell">Extra</th>
                  </tr>
                </thead>
                <tbody>
                  {rowsShown.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-6 text-center text-muted-foreground">
                        No student gets extra marks with these settings.
                      </td>
                    </tr>
                  ) : (
                    rowsShown.map((r) => {
                      const isOpen = expanded === r.roll;
                      const off = r.edited && Math.abs(r.after - r.planned) > 0.05;
                      const itemById = new Map(r.items.map((i) => [i.id, i]));
                      const skippedById = new Map(r.skipped.map((x) => [x.id, x.reason]));
                      const shownIds = allIds.filter((id) => chosenSet.has(id));
                      return (
                        <Fragment key={r.roll}>
                          <tr
                            className="cursor-pointer hover:bg-muted/50"
                            onClick={() => setExpanded(isOpen ? null : r.roll)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                setExpanded(isOpen ? null : r.roll);
                              }
                            }}
                            tabIndex={0}
                            aria-expanded={isOpen}
                          >
                            <td className="text-muted-foreground">
                              {isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                            </td>
                            <td className="min-w-0">
                              <span className="block">
                                {r.name}
                                {r.edited && <span className="ml-2 rounded-full bg-muted px-2 py-0.5 text-[10px]">edited</span>}
                              </span>
                              <span className="block text-xs text-muted-foreground">{r.roll}</span>
                            </td>
                            <td className="tams-numeral hidden sm:table-cell">{formatWeight(r.current)}</td>
                            <td className="tams-numeral font-medium">
                              {formatWeight(r.after)}
                              {/* phones: the extra goes under the new total instead of its own column */}
                              <span className="block text-xs font-normal text-primary sm:hidden">+{formatWeight(r.after - r.current)}</span>
                            </td>
                            <td className="tams-numeral hidden text-primary sm:table-cell">+{formatWeight(r.after - r.current)}</td>
                          </tr>
                          {isOpen && (
                            <tr className="bg-muted/30">
                              <td colSpan={5}>
                                <div className="space-y-2 py-1">
                                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                                    <span>
                                      Change any new mark and the rest re-balance to keep +{formatWeight(r.planned - r.current)}.
                                      {r.below ? " Below the class average, so the below-average limits apply." : ""}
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
                                  <ul className="grid gap-2 md:grid-cols-2">
                                    {shownIds.map((id) => {
                                      const i = itemById.get(id);
                                      if (!i) {
                                        const reason = skippedById.get(id);
                                        return (
                                          <li key={id} className="rounded-md border bg-background p-2 text-muted-foreground">
                                            <p className="text-sm">{titleOf.get(id)}</p>
                                            <p className="text-xs">
                                              {reason === "absent" ? "No mark (absent), so no extra marks" : "Can't get extra marks"} · max {totalOfId.get(id)}
                                            </p>
                                          </li>
                                        );
                                      }
                                      const key = `${r.roll}:${i.id}`;
                                      const value = r.values.get(i.id) ?? i.base;
                                      const isHand = activeEdits.get(r.roll)?.has(i.id);
                                      return (
                                        <li key={id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border bg-background p-2">
                                          <div className="min-w-0 flex-1 basis-40">
                                            <p className="truncate text-sm font-medium">{titleOf.get(id)}</p>
                                            <p className="text-xs text-muted-foreground">
                                              {i.isNew ? `New, starts at ${formatWeight(i.base)}` : `Original ${formatWeight(i.original)}`} · max{" "}
                                              {totalOfId.get(id)} ·{" "}
                                              <span
                                                data-tip={
                                                  i.capReason === "below"
                                                    ? "The planner keeps below-average students under this. You can type more yourself."
                                                    : i.capReason === "top"
                                                      ? "The planner doesn't pass the top score. You can type more yourself."
                                                      : i.capReason === "raise"
                                                        ? "The most extra marks setting. You can type more yourself."
                                                        : "Up to full marks"
                                                }
                                              >
                                                plan limit {formatWeight(i.cap)}
                                              </span>
                                            </p>
                                          </div>
                                          <div>
                                            <Input
                                              type="number"
                                              inputMode="decimal"
                                              step="any"
                                              min={i.isNew ? 0 : (i.original ?? 0)}
                                              max={totalOfId.get(id)}
                                              value={drafts[key] ?? String(value)}
                                              onChange={(e) => {
                                                setDrafts((d) => ({ ...d, [key]: e.target.value }));
                                                if (fieldErrors[key]) setFieldErrors((f) => ({ ...f, [key]: "" }));
                                              }}
                                              onBlur={() => commitEdit(r.roll, i)}
                                              onKeyDown={(e) => {
                                                if (e.key === "Enter") {
                                                  e.preventDefault();
                                                  e.currentTarget.blur();
                                                }
                                              }}
                                              onWheel={(e) => e.currentTarget.blur()}
                                              onClick={(e) => e.stopPropagation()}
                                              aria-label={`New mark for ${r.name}, ${titleOf.get(id)}`}
                                              aria-invalid={!!fieldErrors[key]}
                                              className={cn("h-9 w-24 text-right font-mono", isHand && "border-primary", value > i.base && "text-primary")}
                                            />
                                          </div>
                                          {fieldErrors[key] && <p className="basis-full text-xs text-destructive">{fieldErrors[key]}</p>}
                                        </li>
                                      );
                                    })}
                                  </ul>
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
          </div>
        )}
      </Step>

      {/* always in reach: save */}
      {plan && (
        <div className="sticky bottom-0 z-10 flex flex-wrap items-center gap-2 rounded-lg border bg-background/95 p-3 shadow-sm backdrop-blur">
          <p className="mr-auto text-xs text-muted-foreground">
            {pickedChanged
              ? "Apply your choice of assessments first."
              : nothingToSave
                ? "Nothing to save yet."
                : `${plural(changes.length, "mark")} raised${extrasActive ? `, ${plural(extras.length, "new assessment")}` : ""} · ${plural(changedStudents, "student")}`}
          </p>
          <Button variant="outline" size="sm" onClick={resetAll} disabled={editCount === 0}>
            <RotateCcw className="mr-1 h-3.5 w-3.5" /> Reset all
          </Button>
          <Button size="sm" onClick={() => setConfirmOpen(true)} disabled={nothingToSave || saving || pickedChanged}>
            Save marks…
          </Button>
        </div>
      )}

      {/* "Apply to all students" when some students were edited by hand */}
      <AlertDialog open={applyAskOpen} onOpenChange={setApplyAskOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Keep the marks you changed by hand?</AlertDialogTitle>
            <AlertDialogDescription>
              You typed in new marks yourself for {plural(editedStudents.length, "student")}. Keep them and re-plan everyone else,
              or replace them with the new plan too?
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
            <p className="text-xs text-muted-foreground">Crossed out: assessments you unticked. Those edits are removed either way.</p>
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

      <AlertDialog open={!!pendingFile} onOpenChange={(o) => !o && setPendingFile(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Replace the current plan?</AlertDialogTitle>
            <AlertDialogDescription>
              You typed in marks yourself for {plural(activeEdits.size, "student")}. Importing replaces the whole plan, so those marks
              will be lost. Use Save plan first if you want to keep them.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button
              onClick={() => {
                const f = pendingFile;
                setPendingFile(null);
                if (f) importPlan(f);
              }}
            >
              Import anyway
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* step 1: confirm what will change */}
      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Save these marks?</AlertDialogTitle>
            <AlertDialogDescription>
              {changes.length > 0 && `This raises ${plural(changes.length, "mark")} in ${classLabel}. `}
              {extrasActive &&
                newMarkStudents > 0 &&
                `It adds ${extraInfo.map((e) => `"${e.cleanTitle}" (out of ${formatWeight(e.total)})`).join(", ")} as new ${
                  extras.length === 1 ? SINGULAR[cat] : "assessments"
                }, with a mark for ${plural(newMarkStudents, "student")}${
                  autoTotal
                    ? `; with the class's best-of every ${SINGULAR[cat]} becomes worth ${formatWeight(realAutoWeight)} absolutes`
                    : ""
                }. `}
              The class average for {catLabel} becomes {formatWeight(newAvg)} / {formatWeight(planPossible)}. Students will see their new
              marks and get a &quot;New marks&quot; notice. The next sync also sends them to the Google Sheet.
              {bestOfDiffers && (
                <span className="mt-2 block text-amber-700 dark:text-amber-400">
                  Your plan uses a different best-of from the class setting. The marks are saved, but students&apos; real totals use the
                  class setting until you change it on the Sections page. The class setting is not changed.
                </span>
              )}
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
            <DialogDescription>Enter your TAMS password to save these marks.</DialogDescription>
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
            {stale && (
              <p className="text-xs text-muted-foreground">
                Your plan is kept when you reload, and worked out again with the new marks. Check it before saving.
              </p>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              {stale ? (
                <>
                  <Button type="button" variant="outline" onClick={savePlan}>
                    <Download className="mr-1 h-3.5 w-3.5" /> Save plan
                  </Button>
                  <Button type="button" onClick={() => window.location.reload()}>
                    Reload page
                  </Button>
                </>
              ) : (
                <>
                  <Button type="button" variant="outline" disabled={saving} onClick={() => setPasswordOpen(false)}>
                    Cancel
                  </Button>
                  <Button type="submit" disabled={saving || !password || lockLeft > 0}>
                    {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                    {saving ? "Saving…" : "Verify and save"}
                  </Button>
                </>
              )}
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
