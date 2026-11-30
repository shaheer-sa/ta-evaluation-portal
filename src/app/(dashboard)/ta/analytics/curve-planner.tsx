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
import {
  bonusTotal,
  buildBonusPlan,
  buildPlan,
  splitBonus,
  totalFor,
  type BonusSetup,
  type CurveAssessment,
  type CurveMarks,
  type CurveMethod,
  type PlanItem,
} from "@/lib/curve";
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

const METHODS: Record<CurveMethod, { label: string; help: string }> = {
  fair: {
    label: "Close the gap (keeps ranking)",
    help: "Recommended. Each student gets the same share of the marks they're missing, so the lowest gain the most. Gaps get smaller but never close: nobody passes a student who was ahead of them, so students who did better stay ahead.",
  },
  flat: {
    label: "Same bonus for everyone",
    help: "Every student it applies to gets the same extra absolutes, unless a limit below stops them.",
  },
  scale: {
    label: "Scale up",
    help: "Totals are multiplied by the same factor, unless a limit below stops them. Higher scorers gain more.",
  },
};

const MAX_WRONG = 5;
const LOCK_SECONDS = 60;

type Change = { roll: string; name: string; assessmentId: string; title: string; from: number; to: number };
type Mode = "raise" | "new";

const selectClass =
  "h-9 w-full rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const num = (v: string) => (v.trim() === "" ? null : Number(v));
// marks are always worked out with the planning best-of (its "counted" flags), so this is always on
const applyBestOf = true;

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
  const [open, setOpen] = useState(false);

  // ── settings
  const marked = useMemo(() => assessments.filter((a) => a.graded > 0 && a.total_marks > 0), [assessments]);
  const types = useMemo(
    () => ["quiz", "assignment", "cp", "project"].filter((t) => marked.some((a) => a.type === t)),
    [marked]
  );
  const [category, setCategory] = useState<string>("quiz");
  const cat = category === "overall" || types.includes(category) ? category : types[0] || "overall";
  const [mode, setMode] = useState<Mode>("raise");
  const canAddNew = ["quiz", "assignment", "cp"].includes(cat);
  const activeMode: Mode = mode === "new" && canAddNew ? "new" : "raise";
  // best-of used only for planning: starts at the class's real setting and is never saved
  const realK = { quiz: bestOf.quiz ?? null, assignment: bestOf.assignment ?? null };
  const [planKText, setPlanKText] = useState({
    quiz: realK.quiz ? String(realK.quiz) : "",
    assignment: realK.assignment ? String(realK.assignment) : "",
  });
  const [target, setTarget] = useState("");
  const [method, setMethod] = useState<CurveMethod>("fair");
  const [goal, setGoal] = useState<"target" | "fixed">("target");
  const [fixedText, setFixedText] = useState("");
  const [includeAbove, setIncludeAbove] = useState(false);
  const [step, setStep] = useState(0.5);
  const [bufferText, setBufferText] = useState("5");
  const [showAll, setShowAll] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  // new assessment
  const [newTitle, setNewTitle] = useState("");
  const [newTotalText, setNewTotalText] = useState("10");
  const [newWeightText, setNewWeightText] = useState("");
  const fixedMode = method === "flat" && goal === "fixed";

  // ── planning best-of: how many of each type count (null = all of them)
  const countOfType = (t: string, withNew = activeMode === "new" && t === cat) =>
    assessments.filter((a) => a.type === t).length + (withNew ? 1 : 0);
  const planKInfo = (["quiz", "assignment"] as const).map((t) => {
    const text = planKText[t].trim();
    const count = countOfType(t);
    if (text === "") return { t, k: null as number | null, error: "", count };
    const k = Number(text);
    if (!Number.isInteger(k) || k < 1) return { t, k: null, error: "Enter a whole number, 1 or more.", count };
    // asking for more than there are means all of them count
    return { t, k: k >= count ? null : k, error: "", count };
  });
  const planKQuiz = planKInfo[0].k;
  const planKAssignment = planKInfo[1].k;
  const planKError = planKInfo.some((x) => x.error);
  const planK = useMemo(() => ({ quiz: planKQuiz, assignment: planKAssignment }), [planKQuiz, planKAssignment]);

  // weight of an assessment under the planning best-of. Classes that share a total
  // weight for quizzes/assignments split it over the ones that count (like the database does)
  const weightFor = (a: { type: string; weight: number }, withNew: boolean) => {
    const W = a.type === "quiz" ? categoryTotals.quiz : a.type === "assignment" ? categoryTotals.assignment : null;
    if (!W) return Number(a.weight) || 0;
    const count = countOfType(a.type, withNew);
    const k = a.type === "quiz" ? planK.quiz : planK.assignment;
    return Math.round((W / (k && k < count ? k : count)) * 10000) / 10000;
  };

  // ── data in the planner's shape (weights as they are before anything is added)
  const curveAssessments: CurveAssessment[] = useMemo(
    () =>
      marked
        .filter((a) => (cat === "overall" ? types.includes(a.type) : a.type === cat))
        .map((a) => ({
          id: a.id,
          title: a.title,
          type: a.type,
          total: Number(a.total_marks),
          weight: weightFor({ type: a.type, weight: Number(a.weight) || 0 }, false),
        })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [marked, cat, types, planK, categoryTotals, assessments]
  );
  // marks with "counts or not" worked out again for the planning best-of
  // (same order as the database: best percentage first, older first on ties)
  const curveMarks: CurveMarks = useMemo(() => {
    const info = new Map(assessments.map((a) => [a.id, a]));
    const out: CurveMarks = new Map();
    for (const m of marks) {
      if (!out.has(m.roll_number)) out.set(m.roll_number, new Map());
      out.get(m.roll_number)!.set(m.assessment_id, { score: m.score === null ? null : Number(m.score), counted: m.score !== null });
    }
    for (const mine of out.values()) {
      for (const t of ["quiz", "assignment"] as const) {
        const k = planK[t];
        if (!k) continue;
        const list = [...mine.entries()]
          .filter(([id, v]) => v.score !== null && info.get(id)?.type === t && Number(info.get(id)?.total_marks) > 0)
          .map(([id, v]) => {
            const a = info.get(id)!;
            return { id, pct: (v.score as number) / Number(a.total_marks), age: String(a.created_at) };
          })
          .sort((x, y) => y.pct - x.pct || x.age.localeCompare(y.age) || x.id.localeCompare(y.id));
        list.forEach((e, i) => {
          const v = mine.get(e.id)!;
          mine.set(e.id, { ...v, counted: i < k });
        });
      }
    }
    return out;
  }, [marks, assessments, planK]);
  const people = useMemo(
    () => students.filter((s) => s.graded > 0).map((s) => ({ roll: s.roll_number, name: s.full_name })),
    [students]
  );
  const possible = useMemo(
    () => possibleWeight(curveAssessments.map((a) => ({ type: a.type, weight: a.weight, graded: 1 })), planK),
    [curveAssessments, planK]
  );
  const currentOf = useMemo(
    () => new Map(people.map((p) => [p.roll, totalFor(p.roll, curveAssessments, curveMarks, applyBestOf)])),
    [people, curveAssessments, curveMarks]
  );
  const currentAvg = people.length ? [...currentOf.values()].reduce((s, v) => s + v, 0) / people.length : 0;

  // ── new assessment setup (weights, best-of, what the type is worth after)
  const typeAll = useMemo(() => assessments.filter((a) => a.type === cat), [assessments, cat]);
  const autoTotal = cat === "quiz" ? categoryTotals.quiz : cat === "assignment" ? categoryTotals.assignment : null;
  const typeBestOf = cat === "quiz" ? planK.quiz : cat === "assignment" ? planK.assignment : null;
  const newTotal = num(newTotalText);
  const newTitleClean = (newTitle.trim() || NEW_TITLE[cat] || "Bonus").slice(0, 100);
  const typicalWeight = useMemo(() => {
    const ws = typeAll.map((a) => Number(a.weight) || 0).filter((w) => w > 0).sort((a, b) => a - b);
    return ws.length ? ws[Math.floor(ws.length / 2)] : 1;
  }, [typeAll]);
  // with the new assessment added: under the planning best-of, and under the class's real one
  const shareOver = (k: number | null | undefined, count: number) => (k && k < count ? k : count);
  const autoWeight = autoTotal ? Math.round((autoTotal / shareOver(typeBestOf, typeAll.length + 1)) * 10000) / 10000 : null;
  const realK_cat = cat === "quiz" ? realK.quiz : cat === "assignment" ? realK.assignment : null;
  const realAutoWeight = autoTotal ? Math.round((autoTotal / shareOver(realK_cat, typeAll.length + 1)) * 10000) / 10000 : null;
  const newWeight = autoWeight ?? num(newWeightText) ?? typicalWeight;
  const titleTaken = assessments.some((a) => a.title.trim().toLowerCase() === newTitleClean.toLowerCase());
  const newError =
    activeMode !== "new"
      ? null
      : newTotal === null || !Number.isFinite(newTotal) || newTotal <= 0 || newTotal > 1000
        ? "Out of must be a number between 1 and 1000."
        : !Number.isFinite(newWeight) || newWeight <= 0 || newWeight > 100
          ? "Weight must be more than 0 and at most 100."
          : titleTaken
            ? `This class already has an assessment called "${newTitleClean}".`
            : null;
  const bonusSetup: BonusSetup | null = useMemo(() => {
    if (activeMode !== "new" || newError || newTotal === null) return null;
    return {
      total: newTotal,
      weightOf: (id: string) => autoWeight ?? curveAssessments.find((a) => a.id === id)?.weight ?? 0,
      extraWeight: newWeight,
      bestOf: typeBestOf,
    };
  }, [activeMode, newError, newTotal, autoWeight, curveAssessments, newWeight, typeBestOf]);
  const possibleNew = useMemo(() => {
    if (!bonusSetup) return possible;
    const list = [
      ...curveAssessments.map((a) => ({ type: a.type, weight: bonusSetup.weightOf(a.id), graded: 1 })),
      { type: cat, weight: bonusSetup.extraWeight, graded: 1 },
    ];
    return possibleWeight(list, planK);
  }, [bonusSetup, curveAssessments, cat, planK, possible]);
  const planPossible = activeMode === "new" ? possibleNew : possible;
  // does the plan's best-of differ from the class's real one (for the types in this plan)?
  const bestOfDiffers = planKInfo.some(
    (x) =>
      (cat === "overall" ? types.includes(x.t) : cat === x.t) &&
      (x.k ?? null) !== (realK[x.t] && realK[x.t]! < x.count ? realK[x.t] : null)
  );
  const currentPct = planPossible > 0 ? (currentAvg / planPossible) * 100 : 0;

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
  const ready =
    people.length > 0 &&
    planPossible > 0 &&
    !bufferError &&
    !planKError &&
    (fixedMode ? fixedNum !== null && !fixedError : targetNum !== null && !targetError) &&
    (activeMode === "raise" || !!bonusSetup);
  const optionsBase = {
    method,
    targetPct: fixedMode ? 0 : (targetNum ?? 0),
    includeAbove: fixedMode ? true : includeAbove,
    applyBestOf,
    step,
    fixedBonus: fixedMode ? fixedNum : null,
    buffer: bufferNum,
  };

  // ── which assessments get extra marks (raise mode). `chosen` is what the plan uses;
  // `picked` is the TA's ticks, used once they press "Apply to all students".
  const allIds = useMemo(() => curveAssessments.map((a) => a.id), [curveAssessments]);
  const [chosen, setChosen] = useState<Set<string> | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  useEffect(() => {
    setChosen(null);
    setPicked(new Set(allIds));
  }, [cat, allIds]);
  const chosenSet = useMemo(() => chosen ?? new Set(allIds), [chosen, allIds]);
  const pickedChanged =
    activeMode === "raise" && (picked.size !== chosenSet.size || [...picked].some((id) => !chosenSet.has(id)));

  const plan = useMemo(() => {
    if (!ready || activeMode !== "raise") return null;
    return buildPlan(people, curveAssessments, curveMarks, possible, { ...optionsBase, allowed: chosenSet });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, activeMode, people, curveAssessments, curveMarks, possible, chosenSet, method, targetNum, fixedNum, includeAbove, planK, step, bufferNum, fixedMode]);

  const existingByAge = useMemo(() => {
    const age = new Map(assessments.map((a) => [a.id, a.created_at]));
    return [...curveAssessments].sort(
      (x, y) => String(age.get(x.id)).localeCompare(String(age.get(y.id))) || x.id.localeCompare(y.id)
    );
  }, [curveAssessments, assessments]);
  const bonusPlan = useMemo(() => {
    if (!ready || activeMode !== "new" || !bonusSetup) return null;
    return buildBonusPlan(people, existingByAge, curveMarks, bonusSetup, currentOf, possibleNew, optionsBase);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, activeMode, bonusSetup, people, existingByAge, curveMarks, currentOf, possibleNew, method, targetNum, fixedNum, includeAbove, step, bufferNum, fixedMode]);

  // ── marks typed in by hand. Raise: roll -> assessment -> value. New: roll -> value.
  // Kept when settings change (the rest re-balances) until the TA resets them.
  const [handEdits, setHandEdits] = useState<Map<string, Map<string, number>>>(new Map());
  const [bonusEdits, setBonusEdits] = useState<Map<string, number>>(new Map());
  const byId = useMemo(() => new Map(curveAssessments.map((a) => [a.id, a])), [curveAssessments]);
  const activeEdits = useMemo(() => {
    const out = new Map<string, Map<string, number>>();
    for (const [roll, m] of handEdits) {
      const kept = new Map([...m].filter(([id]) => byId.has(id) && chosenSet.has(id)));
      if (kept.size > 0) out.set(roll, kept);
    }
    return out;
  }, [handEdits, byId, chosenSet]);
  const editCount =
    activeMode === "raise" ? [...activeEdits.values()].reduce((s, m) => s + m.size, 0) : bonusEdits.size;
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  function resetAll() {
    if (activeMode === "raise") setHandEdits(new Map());
    else setBonusEdits(new Map());
    setDrafts({});
    setFieldErrors({});
  }

  // raise mode: final marks per student (the plan, re-balanced around any hand edits)
  const finalRows = useMemo(() => {
    if (!plan) return [];
    return plan.students.map((s) => {
      const locked = activeEdits.get(s.roll);
      const items = s.items.map((i) => byId.get(i.id)!).filter(Boolean);
      const originals = new Map(s.items.map((i) => [i.id, i.original]));
      const caps = new Map(s.items.map((i) => [i.id, i.cap]));
      const values =
        locked && locked.size > 0
          ? splitBonus(items, originals, s.planned - s.current, step, locked, caps)
          : new Map(s.items.map((i) => [i.id, i.suggested]));
      const after = totalFor(s.roll, curveAssessments, curveMarks, applyBestOf, values);
      return { ...s, values, after, edited: !!locked && locked.size > 0 };
    });
  }, [plan, activeEdits, byId, step, curveAssessments, curveMarks]);

  // new mode: each student's mark on the new assessment
  const bonusRows = useMemo(() => {
    if (!bonusPlan || !bonusSetup) return [];
    return bonusPlan.students.map((s) => {
      const hand = bonusEdits.get(s.roll);
      const score = hand ?? s.score;
      return { ...s, score, after: bonusTotal(s.roll, existingByAge, curveMarks, bonusSetup, score), edited: hand !== undefined };
    });
  }, [bonusPlan, bonusSetup, bonusEdits, existingByAge, curveMarks]);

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

  const rows = activeMode === "raise" ? finalRows : bonusRows;
  const hasPlan = activeMode === "raise" ? !!plan : !!bonusPlan;
  const reachable = activeMode === "raise" ? plan?.reachable : bonusPlan?.reachable;
  const strength = activeMode === "raise" ? plan?.strength : bonusPlan?.strength;
  const changeCount = activeMode === "raise" ? changes.length : bonusRows.length;
  const changedStudents = activeMode === "raise" ? new Set(changes.map((c) => c.roll)).size : bonusRows.length;
  const newAvg = rows.length ? rows.reduce((s, r) => s + r.after, 0) / rows.length : currentAvg;
  const byLowest = <T extends { current: number; roll: string }>(a: T, b: T) =>
    a.current - b.current || a.roll.localeCompare(b.roll, undefined, { numeric: true });
  const raiseShown = finalRows.filter((r) => showAll || Math.abs(r.after - r.current) > 1e-9).sort(byLowest);
  const bonusShown = [...bonusRows].sort(byLowest);
  const nothingShown = activeMode === "raise" ? raiseShown.length === 0 : bonusShown.length === 0;

  const capMessage = (item: PlanItem, total: number) =>
    item.capReason === "below"
      ? `Below-average students can't go above ${formatWeight(item.cap)} here (${formatWeight(bufferNum)} under the top score, never full marks).`
      : item.capReason === "top"
        ? `Can't pass the top score of ${formatWeight(item.cap)} on this assessment.`
        : `Can't be above the max of ${total}.`;

  function takeDraft(key: string) {
    const raw = drafts[key];
    setDrafts((d) => {
      const next = { ...d };
      delete next[key];
      return next;
    });
    return raw;
  }

  function commitEdit(roll: string, item: PlanItem) {
    const key = `${roll}:${item.id}`;
    if (drafts[key] === undefined) return;
    const raw = takeDraft(key) as string;
    const a = byId.get(item.id);
    const v = Number(raw);
    let error = "";
    if (raw.trim() === "" || !Number.isFinite(v)) error = "Enter a number.";
    else if (v < item.original - 1e-9) error = `Can't be below the original ${formatWeight(item.original)}.`;
    else if (v > item.cap + 1e-9) error = capMessage(item, a?.total ?? item.cap);
    setFieldErrors((e) => ({ ...e, [key]: error }));
    if (error) return;
    setHandEdits((prev) => {
      const next = new Map(prev);
      const mine = new Map(next.get(roll) || []);
      mine.set(item.id, Math.round(v * 10000) / 10000);
      next.set(roll, mine);
      return next;
    });
  }

  function commitBonusEdit(roll: string, keep: number, cap: number, below: boolean) {
    const key = `${roll}:new`;
    if (drafts[key] === undefined) return;
    const raw = takeDraft(key) as string;
    const v = Number(raw);
    let error = "";
    if (raw.trim() === "" || !Number.isFinite(v)) error = "Enter a number.";
    else if (v < keep - 1e-9) error = `Can't be below ${formatWeight(keep)}, or this student's total would drop.`;
    else if (v > cap + 1e-9)
      error = below
        ? `Below-average students can't go above ${formatWeight(cap)} (${formatWeight(bufferNum)} under full marks).`
        : `Can't be above the max of ${formatWeight(cap)}.`;
    setFieldErrors((e) => ({ ...e, [key]: error }));
    if (error) return;
    setBonusEdits((prev) => new Map(prev).set(roll, Math.round(v * 10000) / 10000));
  }

  function resetStudent(roll: string) {
    if (activeMode === "raise") {
      setHandEdits((prev) => {
        const next = new Map(prev);
        next.delete(roll);
        return next;
      });
    } else {
      setBonusEdits((prev) => {
        const next = new Map(prev);
        next.delete(roll);
        return next;
      });
    }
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

  function requestBody() {
    if (activeMode === "raise") {
      return {
        scId,
        password,
        mode: "raise",
        changes: changes.map((c) => ({ roll: c.roll, assessmentId: c.assessmentId, from: c.from, to: c.to })),
      };
    }
    // what the plan is based on, so the server can spot changes made since
    const typeIds = new Set(typeAll.map((a) => a.id));
    const snapshot = {
      assessmentIds: [...typeIds],
      marks: marks
        .filter((m) => m.score !== null && typeIds.has(m.assessment_id))
        .map((m) => ({ roll: m.roll_number, assessmentId: m.assessment_id, score: Number(m.score) })),
    };
    return {
      scId,
      password,
      mode: "new",
      assessment: { type: cat, title: newTitleClean, maxMarks: newTotal, weight: newWeight },
      marks: bonusRows.map((r) => ({ roll: r.roll, score: r.score })),
      snapshot,
    };
  }

  async function submit() {
    if (savingRef.current || lockLeft > 0 || !password || changeCount === 0) return;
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
        toast.success(
          data.created
            ? `Added "${newTitleClean}" with marks for ${data.students} student${data.students === 1 ? "" : "s"}.`
            : `Updated ${data.updated} mark${data.updated === 1 ? "" : "s"} for ${data.students} student${data.students === 1 ? "" : "s"}.`,
          { id: "curve" }
        );
        setPasswordOpen(false);
        setPassword("");
        setWrong(0);
        setTarget("");
        setFixedText("");
        setNewTitle("");
        setHandEdits(new Map());
        setBonusEdits(new Map());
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

  if (marked.length === 0) return null;

  const catLabel = CATEGORY_LABELS[cat]?.toLowerCase() ?? "";

  return (
    <Card data-edge>
      <CardContent className="space-y-4">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          className="flex w-full items-center justify-between gap-3 rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
                <span className="text-xs text-muted-foreground">Give extra marks by</span>
                <select value={activeMode} onChange={(e) => setMode(e.target.value as Mode)} className={selectClass}>
                  <option value="raise">Raising existing marks</option>
                  <option value="new" disabled={!canAddNew}>
                    Adding a new assessment{canAddNew ? "" : " (pick one category)"}
                  </option>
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
                  <span className="text-xs text-muted-foreground">
                    Bonus per student (absolutes, out of {formatWeight(planPossible)})
                  </span>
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
                  <span className="text-xs text-muted-foreground">
                    Target class average (now {formatWeight(currentPct)}% = {formatWeight(currentAvg)} /{" "}
                    {formatWeight(planPossible)})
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
                      <span className="text-xs text-muted-foreground">
                        = {formatWeight((targetNum / 100) * planPossible)} / {formatWeight(planPossible)}
                      </span>
                    )}
                  </div>
                  {targetError && <span className="block text-xs text-destructive">{targetError}</span>}
                </label>
              )}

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
                <span className="text-xs text-muted-foreground">
                  Below-average students stay at least this many marks under the{" "}
                  {activeMode === "new" ? "full marks" : "top score"}
                </span>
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
              {planKInfo
                .filter((x) => (cat === "overall" ? types.includes(x.t) : cat === x.t))
                .map((x) => {
                  const real = realK[x.t];
                  return (
                    <label key={x.t} className="space-y-1">
                      <span className="text-xs text-muted-foreground">
                        Best-of for planning: {CATEGORY_LABELS[x.t].toLowerCase()} (class setting:{" "}
                        {real ? `best ${real}` : "all count"})
                      </span>
                      <div className="flex items-center gap-2">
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
                          {activeMode === "new" && cat === x.t ? " (with the new one)" : ""}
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
              <div className="flex flex-col justify-end gap-2 text-sm">
                {!fixedMode && (
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={includeAbove}
                      onChange={(e) => setIncludeAbove(e.target.checked)}
                      className="h-4 w-4"
                    />
                    Also give extra marks to students above the target
                  </label>
                )}
              </div>
            </div>

            {activeMode === "new" ? (
              <div className="space-y-2 rounded-lg border p-3">
                <span className="text-sm font-medium">New {SINGULAR[cat]}</span>
                <div className="grid gap-3 text-sm sm:grid-cols-3">
                  <label className="space-y-1">
                    <span className="text-xs text-muted-foreground">Title</span>
                    <Input
                      value={newTitle}
                      onChange={(e) => setNewTitle(e.target.value)}
                      placeholder={NEW_TITLE[cat]}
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
                      value={newTotalText}
                      onChange={(e) => setNewTotalText(e.target.value)}
                      onWheel={(e) => e.currentTarget.blur()}
                      className="h-9 w-28"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-xs text-muted-foreground">Weight (absolutes)</span>
                    {autoWeight !== null ? (
                      <p className="flex min-h-9 items-center text-xs text-muted-foreground">
                        {formatWeight(autoWeight)} each. This class shares {formatWeight(autoTotal)} absolutes across all{" "}
                        {catLabel}, so every one becomes {formatWeight(autoWeight)}.
                      </p>
                    ) : (
                      <Input
                        type="number"
                        inputMode="decimal"
                        min={0}
                        step="any"
                        value={newWeightText}
                        onChange={(e) => setNewWeightText(e.target.value)}
                        onWheel={(e) => e.currentTarget.blur()}
                        placeholder={formatWeight(typicalWeight)}
                        className="h-9 w-28"
                      />
                    )}
                  </label>
                </div>
                {newError ? (
                  <p className="text-xs text-destructive">{newError}</p>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    The existing marks don&apos;t change. Every student gets a mark in the new {SINGULAR[cat]}, at least enough
                    that their total doesn&apos;t drop.{typeBestOf ? ` Planning best-of: best ${typeBestOf}, the new one included.` : ""}
                  </p>
                )}
              </div>
            ) : (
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
                      The plan uses {chosenSet.size} of {allIds.length}. Unticked ones keep their marks but still count in the
                      totals.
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
            )}

            <p className="text-xs text-muted-foreground">{METHODS[method].help}</p>
            <p className="text-xs text-muted-foreground">
              {activeMode === "new"
                ? `Limits: below-average students never get full marks in the new ${SINGULAR[cat]} and stay ${formatWeight(bufferNum)} under full marks.`
                : `Limits: absent or missing marks never get extra marks. Nobody passes the top score on an assessment unless the student with the top score gets more too. Below-average students never get full marks and stay ${formatWeight(bufferNum)} under the top score.`}
            </p>
            {bestOfDiffers && (
              <p className="text-xs text-amber-700 dark:text-amber-400">
                This plan uses a different best-of from the class setting. &quot;Now&quot; and &quot;After&quot; follow the
                plan&apos;s best-of; students&apos; real totals follow the class setting until you change it on the Sections page.
              </p>
            )}

            {hasPlan && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="rounded-full bg-primary/10 px-2.5 py-1 font-medium">
                    New class average: {formatWeight(newAvg)} / {formatWeight(planPossible)} (
                    {formatWeight((newAvg / planPossible) * 100)}%)
                  </span>
                  {method === "flat" && strength !== undefined && (
                    <span className="rounded-full bg-muted px-2.5 py-1">
                      Bonus: +{formatWeight(strength)} absolutes each{fixedMode ? "" : " (worked out from the target)"}
                    </span>
                  )}
                  <span className="rounded-full bg-muted px-2.5 py-1">
                    {activeMode === "raise"
                      ? `${changeCount} mark${changeCount === 1 ? "" : "s"} for ${changedStudents} student${changedStudents === 1 ? "" : "s"}`
                      : `New ${SINGULAR[cat]} for ${changedStudents} student${changedStudents === 1 ? "" : "s"}`}
                  </span>
                  {editCount > 0 && (
                    <>
                      <span className="rounded-full bg-muted px-2.5 py-1">{editCount} edited by hand</span>
                      <button
                        type="button"
                        onClick={resetAll}
                        className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
                      >
                        <RotateCcw className="h-3 w-3" /> Reset all to suggested
                      </button>
                    </>
                  )}
                  {reachable === false && !fixedMode && (
                    <span className="text-xs text-amber-700 dark:text-amber-400">
                      The target can&apos;t be reached with these limits. This is the closest it gets.
                    </span>
                  )}
                  {activeMode === "raise" && (
                    <label className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
                      <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} className="h-3.5 w-3.5" />
                      Show students with no change
                    </label>
                  )}
                </div>

                <div className="tams-table-wrap">
                  <table className="tams-table">
                    <thead>
                      <tr>
                        {activeMode === "raise" && <th className="w-8"></th>}
                        <th>Roll number</th>
                        <th>Student</th>
                        <th className="tams-numeral">Now</th>
                        <th className="tams-numeral">After</th>
                        <th className="tams-numeral">Extra</th>
                        {activeMode === "new" && (
                          <th className="tams-numeral">
                            {newTitleClean} (out of {formatWeight(newTotal)})
                          </th>
                        )}
                      </tr>
                    </thead>
                    <tbody>
                      {nothingShown ? (
                        <tr>
                          <td colSpan={7} className="py-6 text-center text-muted-foreground">
                            No student gets extra marks with these settings.
                          </td>
                        </tr>
                      ) : activeMode === "new" ? (
                        bonusShown.map((r) => {
                          const key = `${r.roll}:new`;
                          return (
                            <tr key={r.roll}>
                              <td className="whitespace-nowrap">{r.roll}</td>
                              <td>
                                {r.name}
                                {r.edited && (
                                  <button
                                    type="button"
                                    onClick={() => resetStudent(r.roll)}
                                    className="ml-2 rounded-full bg-muted px-2 py-0.5 text-[10px] hover:bg-muted/70"
                                    data-tip="Reset to suggested"
                                  >
                                    edited ↺
                                  </button>
                                )}
                              </td>
                              <td className="tams-numeral">{formatWeight(r.current)}</td>
                              <td className="tams-numeral font-medium">{formatWeight(r.after)}</td>
                              <td className="tams-numeral text-primary">+{formatWeight(r.after - r.current)}</td>
                              <td className="tams-numeral">
                                <Input
                                  type="number"
                                  inputMode="decimal"
                                  step="any"
                                  min={r.keep}
                                  max={r.cap}
                                  value={drafts[key] ?? String(r.score)}
                                  onChange={(e) => setDrafts((d) => ({ ...d, [key]: e.target.value }))}
                                  onBlur={() => commitBonusEdit(r.roll, r.keep, r.cap, r.below)}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") {
                                      e.preventDefault();
                                      e.currentTarget.blur();
                                    }
                                  }}
                                  onWheel={(e) => e.currentTarget.blur()}
                                  aria-label={`${newTitleClean} mark for ${r.name}`}
                                  aria-invalid={!!fieldErrors[key]}
                                  className={cn("ml-auto h-8 w-24 text-right font-mono", r.edited && "border-primary")}
                                />
                                {fieldErrors[key] && <span className="mt-0.5 block text-xs text-destructive">{fieldErrors[key]}</span>}
                              </td>
                            </tr>
                          );
                        })
                      ) : (
                        raiseShown.map((r) => {
                          const isOpen = expanded === r.roll;
                          const off = Math.abs(r.after - r.planned) > 0.05 && r.edited;
                          return (
                            <Fragment key={r.roll}>
                              <tr className="cursor-pointer hover:bg-muted/50" onClick={() => setExpanded(isOpen ? null : r.roll)}>
                                <td className="text-muted-foreground">
                                  {isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                                </td>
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
                                          Change any new mark and the rest of {r.name}&apos;s extra marks re-balance to keep the plan
                                          of +{formatWeight(r.planned - r.current)}.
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
                                          With your edits this student ends at {formatWeight(r.after)} instead of the planned{" "}
                                          {formatWeight(r.planned)}.
                                        </p>
                                      )}
                                      {r.items.length === 0 ? (
                                        <p className="text-xs text-muted-foreground">No marks that can get extra marks.</p>
                                      ) : (
                                        <table className="tams-table">
                                          <colgroup>
                                            <col />
                                            <col style={{ width: "16%" }} />
                                            <col style={{ width: "20%" }} />
                                            <col style={{ width: "16%" }} />
                                            <col style={{ width: "12%" }} />
                                          </colgroup>
                                          <thead>
                                            <tr>
                                              <th>Assessment</th>
                                              <th className="tams-numeral">Original</th>
                                              <th className="tams-numeral">New</th>
                                              <th className="tams-numeral">Limit</th>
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
                                                      max={i.cap}
                                                      value={drafts[key] ?? String(value)}
                                                      onChange={(e) => setDrafts((d) => ({ ...d, [key]: e.target.value }))}
                                                      onBlur={() => commitEdit(r.roll, i)}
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
                                                    {fieldErrors[key] && (
                                                      <span className="mt-0.5 block text-xs text-destructive">{fieldErrors[key]}</span>
                                                    )}
                                                  </td>
                                                  <td
                                                    className="tams-numeral text-muted-foreground"
                                                    data-tip={
                                                      i.capReason === "below"
                                                        ? "Below average: under the top score, never full marks"
                                                        : i.capReason === "top"
                                                          ? "Can't pass the top score"
                                                          : "Has the top score: up to full marks"
                                                    }
                                                  >
                                                    {formatWeight(i.cap)}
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
                      : "This is only a plan. The real marks don't change until you save them."}
                  </p>
                  <Button variant="outline" onClick={resetAll} disabled={editCount === 0}>
                    <RotateCcw className="mr-1 h-3.5 w-3.5" /> Reset all to suggested
                  </Button>
                  <Button onClick={() => setConfirmOpen(true)} disabled={changeCount === 0 || saving || pickedChanged}>
                    {activeMode === "new" ? `Add ${SINGULAR[cat]} and save marks…` : "Update marks…"}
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

        {/* step 1: confirm what will change */}
        <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{activeMode === "new" ? `Add "${newTitleClean}"?` : "Update the real marks?"}</AlertDialogTitle>
              <AlertDialogDescription>
                {activeMode === "new" ? (
                  <>
                    This adds a new {SINGULAR[cat]} &quot;{newTitleClean}&quot; (out of {formatWeight(newTotal)}) to {classLabel} and
                    gives {changedStudents} student{changedStudents === 1 ? "" : "s"} a mark in it.
                    {realAutoWeight !== null
                      ? ` With the class's best-of, every ${SINGULAR[cat]} becomes worth ${formatWeight(realAutoWeight)} absolutes.`
                      : ` It's worth ${formatWeight(newWeight)} absolutes.`}{" "}
                  </>
                ) : (
                  <>
                    This changes {changeCount} mark{changeCount === 1 ? "" : "s"} for {changedStudents} student
                    {changedStudents === 1 ? "" : "s"} in {classLabel}.{" "}
                  </>
                )}
                The class average for {catLabel} becomes {formatWeight(newAvg)} / {formatWeight(planPossible)}. Students will see
                their new marks and get a &quot;New marks&quot; notice. The next sync also sends them to the Google Sheet.
                {bestOfDiffers && (
                  <span className="mt-2 block text-amber-700 dark:text-amber-400">
                    Your plan uses a different best-of from the class setting. The marks are saved, but students&apos; real
                    totals use the class setting until you change it on the Sections page. The class setting is not changed.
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
              <DialogDescription>
                Enter your TAMS password to{" "}
                {activeMode === "new" ? `add "${newTitleClean}" and save its marks` : `update ${changeCount} marks`}.
              </DialogDescription>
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
                      {saving ? "Saving…" : "Verify and save"}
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
