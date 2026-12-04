"use client";

import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ChevronDown, ChevronRight, Download, Loader2, Plus, RotateCcw, Sparkles, Upload, X } from "lucide-react";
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
const EXTRA_ID = "__planning__";

const METHODS: Record<CurveMethod, { label: string; help: string }> = {
  fair: {
    label: "Close the gap (keeps ranking)",
    help: "Recommended. Each student gets the same share of the marks they're missing, so the lowest gain the most. Gaps get smaller but never close: nobody passes a student who was ahead of them, so students who did better stay ahead.",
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
const PLAN_VERSION = 1;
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

const selectClass =
  "h-9 w-full rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const num = (v: string) => (v.trim() === "" ? null : Number(v));
const round4 = (v: number) => Math.round(v * 10000) / 10000;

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
  const fixedMode = method === "flat" && goal === "fixed";

  // planning assessment (added only for the plan, created when the plan is saved)
  const canAddExtra = ["quiz", "assignment", "cp"].includes(cat);
  const [extraOn, setExtraOn] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newTotalText, setNewTotalText] = useState("10");
  const [newWeightText, setNewWeightText] = useState("");
  const newTotal = num(newTotalText);
  const newTitleClean = (newTitle.trim() || NEW_TITLE[cat] || "Bonus").slice(0, 100);
  const titleTaken = assessments.some((a) => a.title.trim().toLowerCase() === newTitleClean.toLowerCase());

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
  const manualWeight = num(newWeightText) ?? typicalWeight;
  const extraError = !extraOn || !canAddExtra
    ? null
    : newTotal === null || !Number.isFinite(newTotal) || newTotal <= 0 || newTotal > 1000
      ? "Out of must be a number between 1 and 1000."
      : !autoTotal && (!Number.isFinite(manualWeight) || manualWeight <= 0 || manualWeight > 100)
        ? "Weight must be more than 0 and at most 100."
        : titleTaken
          ? `This class already has an assessment called "${newTitleClean}".`
          : null;
  const extraActive = extraOn && canAddExtra && !extraError;

  // ── planning best-of: how many of each type count (null = all of them)
  const countOfType = (t: string, withNew: boolean) => assessments.filter((a) => a.type === t).length + (withNew && t === cat ? 1 : 0);
  const planKInfo = (["quiz", "assignment"] as const).map((t) => {
    const text = planKText[t].trim();
    const count = countOfType(t, extraActive);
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
  const newWeight = autoTotal ? share(autoTotal, typeK, typeAll.length + 1) : manualWeight;
  const realKCat = cat === "quiz" ? realK.quiz : cat === "assignment" ? realK.assignment : null;
  const realNewWeight = autoTotal ? share(autoTotal, realKCat, typeAll.length + 1) : manualWeight;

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
  const extra = useMemo(
    () =>
      extraActive && newTotal !== null
        ? { id: EXTRA_ID, title: newTitleClean, type: cat, total: newTotal, weight: newWeight }
        : null,
    [extraActive, newTotal, newTitleClean, cat, newWeight]
  );
  const weightAfter = useMemo(() => {
    if (!extra) return undefined;
    return (a: CurveAssessment) => {
      const own = Number(assessments.find((x) => x.id === a.id)?.weight) || a.weight;
      return weightFor(a.type, own, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [extra, assessments, planK, categoryTotals]);

  const nowOf = useMemo(() => totalsNow(people, scores, existing, planK), [people, scores, existing, planK]);
  const currentAvg = people.length ? [...nowOf.values()].reduce((s, v) => s + v, 0) / people.length : 0;
  const planPossible = useMemo(
    () =>
      worth(
        [
          ...existing.map((a) => ({ type: a.type, weight: weightAfter ? weightAfter(a) : a.weight })),
          ...(extra ? [{ type: extra.type, weight: extra.weight }] : []),
        ],
        planK
      ),
    [existing, weightAfter, extra, planK]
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

  // ── which assessments get extra marks. `chosen` is what the plan uses; `picked` is
  // the TA's ticks, used once they press "Apply to all students". Reset per category.
  const existingIds = useMemo(() => existing.map((a) => a.id), [existing]);
  const existingKey = existingIds.join(",");
  // kept as the UNticked ones, so everything (and a newly added planning quiz) starts ticked
  const [chosenOff, setChosenOff] = useState<Set<string>>(new Set());
  const [pickedOff, setPickedOff] = useState<Set<string>>(new Set());
  // a plan being imported brings its own ticks: use them instead of the reset below
  const restoreOffRef = useRef<Set<string> | null>(null);
  useEffect(() => {
    const off = restoreOffRef.current ?? new Set<string>();
    restoreOffRef.current = null;
    setChosenOff(new Set(off));
    setPickedOff(new Set(off));
  }, [cat, existingKey]);
  const allIds = useMemo(() => [...existingIds, ...(extraActive ? [EXTRA_ID] : [])], [existingIds, extraActive]);
  const chosenSet = useMemo(() => new Set(allIds.filter((id) => !chosenOff.has(id))), [allIds, chosenOff]);
  const picked = useMemo(() => new Set(allIds.filter((id) => !pickedOff.has(id))), [allIds, pickedOff]);
  const pickedChanged = picked.size !== chosenSet.size || [...picked].some((id) => !chosenSet.has(id));

  const ready =
    people.length > 0 &&
    planPossible > 0 &&
    !bufferError &&
    !raiseError &&
    !planKError &&
    !(extraOn && canAddExtra && extraError) &&
    (fixedMode ? fixedNum !== null && !fixedError : targetNum !== null && !targetError);

  const plan = useMemo(() => {
    if (!ready) return null;
    return buildPlan(
      people,
      scores,
      { existing, bestOf: planK, allowed: chosenSet, extra, weightAfter },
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
  }, [ready, people, scores, existing, planK, chosenSet, extra, weightAfter, method, fixedMode, targetNum, includeAbove, step, fixedNum, bufferNum, raiseNum]);

  // ── marks typed in by hand: roll -> assessment -> value. Kept when settings change
  // (the rest re-balances around them) until the TA resets them.
  const [handEdits, setHandEdits] = useState<Map<string, Map<string, number>>>(new Map());
  const titleOf = useMemo(() => {
    const m = new Map(existing.map((a) => [a.id, a.title]));
    m.set(EXTRA_ID, `${newTitleClean} (new)`);
    return m;
  }, [existing, newTitleClean]);
  const totalOfId = useMemo(() => {
    const m = new Map(existing.map((a) => [a.id, a.total]));
    if (newTotal !== null) m.set(EXTRA_ID, newTotal);
    return m;
  }, [existing, newTotal]);
  const activeEdits = useMemo(() => {
    const out = new Map<string, Map<string, number>>();
    for (const [roll, m] of handEdits) {
      const kept = new Map([...m].filter(([id]) => chosenSet.has(id) && (id !== EXTRA_ID || extraActive) && titleOf.has(id)));
      if (kept.size > 0) out.set(roll, kept);
    }
    return out;
  }, [handEdits, chosenSet, extraActive, titleOf]);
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
      if (s.extraBase !== null && !values.has(EXTRA_ID)) values.set(EXTRA_ID, s.extraBase);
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
  const newMarks = useMemo(
    () => (extraActive ? finalRows.map((r) => ({ roll: r.roll, score: r.values.get(EXTRA_ID) ?? r.extraBase ?? 0 })) : []),
    [finalRows, extraActive]
  );
  const changedStudents = new Set([...changes.map((c) => c.roll), ...newMarks.map((m) => m.roll)]).size;
  const newAvg = finalRows.length ? finalRows.reduce((s, r) => s + r.after, 0) / finalRows.length : currentAvg;
  const rowsShown = finalRows
    .filter((r) => showAll || extraActive || Math.abs(r.after - r.current) > 1e-9)
    .sort((a, b) => a.current - b.current || a.roll.localeCompare(b.roll, undefined, { numeric: true }));
  const nothingToSave = changes.length === 0 && newMarks.length === 0;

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

  function removeExtra() {
    setExtraOn(false);
    setChosenOff((s) => new Set([...s].filter((id) => id !== EXTRA_ID)));
    setPickedOff((s) => new Set([...s].filter((id) => id !== EXTRA_ID)));
    setHandEdits((prev) => {
      const next = new Map<string, Map<string, number>>();
      for (const [roll, m] of prev) {
        const kept = new Map([...m].filter(([id]) => id !== EXTRA_ID));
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
    let newAssessment = null;
    if (extraActive && newMarks.length > 0) {
      // what the plan is based on, so the server can spot changes made since
      const typeIds = new Set(typeAll.map((a) => a.id));
      newAssessment = {
        type: cat,
        title: newTitleClean,
        maxMarks: newTotal,
        weight: realNewWeight,
        marks: newMarks,
        snapshot: {
          assessmentIds: [...typeIds],
          marks: marks
            .filter((m) => m.score !== null && typeIds.has(m.assessment_id))
            .map((m) => ({ roll: m.roll_number, assessmentId: m.assessment_id, score: Number(m.score) })),
        },
      };
    }
    return { scId, password, changes, newAssessment };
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
          data.updated ? `raised ${data.updated} mark${data.updated === 1 ? "" : "s"}` : "",
          data.created ? `added "${newTitleClean}" with ${data.newMarks} mark${data.newMarks === 1 ? "" : "s"}` : "",
        ].filter(Boolean);
        toast.success(`Saved: ${parts.join(" and ")}.`, { id: "curve" });
        setPasswordOpen(false);
        setPassword("");
        setWrong(0);
        setTarget("");
        setFixedText("");
        setNewTitle("");
        setExtraOn(false);
        setHandEdits(new Map());
        setChosenOff(new Set());
        setPickedOff(new Set());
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

  // ── save a plan to a file, and load it back later
  const fileRef = useRef<HTMLInputElement>(null);
  const [importNote, setImportNote] = useState<string[] | null>(null);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const importingRef = useRef(false);
  const marksPrint = (category: string) => {
    const want = new Set(category === "overall" ? types : [category]);
    const ids = new Set(assessments.filter((a) => want.has(a.type)).map((a) => a.id));
    return fingerprint(marks.filter((m) => ids.has(m.assessment_id)).map((m) => `${m.roll_number}|${m.assessment_id}|${m.score ?? ""}`));
  };

  const planSavedAt = useRef(0);
  function savePlan() {
    if (Date.now() - planSavedAt.current < 1500) return; // a double click gives one file
    planSavedAt.current = Date.now();
    const data = {
      kind: PLAN_KIND,
      version: PLAN_VERSION,
      savedAt: new Date().toISOString(),
      scId,
      classLabel,
      settings: { category: cat, method, goal, fixedText, target, includeAbove, step, bufferText, raiseText, planKText },
      off: [...chosenOff].filter((id) => allIds.includes(id)),
      extra: extraOn && canAddExtra ? { title: newTitle, totalText: newTotalText, weightText: newWeightText } : null,
      edits: [...handEdits].flatMap(([roll, m]) => [...m].map(([id, value]) => ({ roll, id, value }))),
      marks: marksPrint(cat),
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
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

  async function importPlan(file: File) {
    if (importingRef.current) return;
    importingRef.current = true;
    try {
      if (file.size > MAX_PLAN_FILE) throw new Error("That file is too big to be a TAMS plan.");
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let p: any;
      try {
        p = JSON.parse(await file.text());
      } catch {
        throw new Error("That file isn't a TAMS plan.");
      }
      if (!p || p.kind !== PLAN_KIND) throw new Error("That file isn't a TAMS plan.");
      if (p.version !== PLAN_VERSION) throw new Error("This plan was made by a different version of TAMS and can't be opened.");
      if (p.scId !== scId) {
        throw new Error(`This plan is for ${typeof p.classLabel === "string" ? p.classLabel : "another class"}. Open that class on Analytics to use it.`);
      }
      const st = p.settings || {};
      const str = (v: unknown, fallback: string) => (typeof v === "string" ? v.slice(0, 50) : fallback);
      const category = typeof st.category === "string" && (st.category === "overall" || types.includes(st.category)) ? st.category : null;
      if (!category) throw new Error("The assessments this plan was made for aren't in this class any more.");
      const when = new Date(typeof p.savedAt === "string" ? p.savedAt : "");
      const notes: string[] = [Number.isNaN(when.getTime()) ? "Plan loaded." : `Plan from ${when.toLocaleString()} loaded.`];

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

      // planning assessment
      const canExtra = ["quiz", "assignment", "cp"].includes(category);
      const hasExtra = !!p.extra && typeof p.extra === "object" && canExtra;
      if (hasExtra) {
        setExtraOn(true);
        setNewTitle(str(p.extra.title, "").slice(0, 100));
        setNewTotalText(str(p.extra.totalText, "10"));
        setNewWeightText(str(p.extra.weightText, ""));
      } else {
        setExtraOn(false);
      }

      // ticks
      const known = new Set([...assessments.map((a) => a.id), EXTRA_ID]);
      const off = new Set<string>((Array.isArray(p.off) ? p.off : []).filter((id: unknown) => typeof id === "string" && known.has(id)));
      if (Array.isArray(p.off) && off.size < p.off.length) notes.push("Some assessments in the plan no longer exist and were left out.");
      if (category !== cat) restoreOffRef.current = off;
      setChosenOff(new Set(off));
      setPickedOff(new Set(off));

      // marks typed by hand: keep the ones that still make sense
      const rolls = new Set(people.map((x) => x.roll));
      const info = new Map(assessments.map((a) => [a.id, a]));
      const edits = new Map<string, Map<string, number>>();
      let dropped = 0;
      for (const e of Array.isArray(p.edits) ? p.edits.slice(0, 20000) : []) {
        const v = Number(e?.value);
        const ok =
          typeof e?.roll === "string" &&
          rolls.has(e.roll) &&
          typeof e?.id === "string" &&
          Number.isFinite(v) &&
          (e.id === EXTRA_ID
            ? hasExtra && v >= 0 && v <= 1000
            : !!info.get(e.id) &&
              (scores.get(e.roll)?.get(e.id) ?? null) !== null &&
              v >= (scores.get(e.roll)?.get(e.id) as number) - 1e-9 &&
              v <= Number(info.get(e.id)!.total_marks) + 1e-9);
        if (!ok) {
          dropped++;
          continue;
        }
        if (!edits.has(e.roll)) edits.set(e.roll, new Map());
        edits.get(e.roll)!.set(e.id, round4(v));
      }
      setHandEdits(edits);
      if (hasExtra) {
        const t = (str(p.extra.title, "").trim() || NEW_TITLE[category] || "Bonus").slice(0, 100).toLowerCase();
        if (assessments.some((a) => a.title.trim().toLowerCase() === t)) {
          notes.push(`"${str(p.extra.title, "") || NEW_TITLE[category]}" already exists in this class, so this plan may have been saved before. Check the marks, and rename or remove the new ${SINGULAR[category] || "assessment"} if you still need it.`);
        }
      }
      if (dropped > 0) notes.push(`${dropped} mark${dropped === 1 ? "" : "s"} you typed no longer fit (the student or mark changed) and ${dropped === 1 ? "was" : "were"} left out.`);
      if (p.marks !== marksPrint(category)) {
        notes.push("Marks in this class changed since the plan was saved, so the suggestions were worked out again with the current marks. Check them before saving.");
      }
      setDrafts({});
      setFieldErrors({});
      setExpanded(null);
      setOpen(true);
      setImportNote(notes);
      toast.success("Plan imported.", { id: "curve-plan" });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't open that plan.", { id: "curve-plan" });
    } finally {
      importingRef.current = false;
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
        {open && (
          <>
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
              <div className="flex items-start justify-between gap-2 rounded-lg border border-primary/30 bg-primary/5 p-3 text-xs">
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
                  <span className="text-xs text-muted-foreground">
                    Target class average (now {formatWeight(currentPct)}% = {formatWeight(currentAvg)} / {formatWeight(planPossible)})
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
                <div className="flex items-center gap-2">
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
                  <span className="text-xs text-muted-foreground">% of its total (e.g. 25% of 35 = +8.75 at most)</span>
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
                          {extraActive && cat === x.t ? " (with the new one)" : ""}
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
              {!fixedMode && (
                <label className="flex items-center gap-2 self-end text-sm">
                  <input type="checkbox" checked={includeAbove} onChange={(e) => setIncludeAbove(e.target.checked)} className="h-4 w-4" />
                  Also give extra marks to students above the target
                </label>
              )}
            </div>

            {/* which assessments the extra marks go on, plus the planning assessment */}
            <div className="space-y-2 rounded-lg border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-medium">Give extra marks on</span>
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
              </div>
              <div className="flex flex-wrap gap-2">
                {allIds.map((id) => {
                  const on = picked.has(id);
                  return (
                    <label
                      key={id}
                      className={cn(
                        "flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-xs transition-colors",
                        on ? "border-primary bg-primary/10" : "text-muted-foreground hover:bg-muted/50",
                        id === EXTRA_ID && "border-dashed"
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
                        className="h-3.5 w-3.5"
                      />
                      {titleOf.get(id)}
                    </label>
                  );
                })}
                {canAddExtra && !extraOn && (
                  <button
                    type="button"
                    onClick={() => setExtraOn(true)}
                    className="flex items-center gap-1 rounded-full border border-dashed px-3 py-1 text-xs text-muted-foreground hover:bg-muted/50 hover:text-foreground"
                  >
                    <Plus className="h-3.5 w-3.5" /> Add a planning {SINGULAR[cat]}
                  </button>
                )}
              </div>

              {extraOn && canAddExtra && (
                <div className="space-y-2 rounded-md border border-dashed p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium">
                      Planning {SINGULAR[cat]}: added to this plan only. It&apos;s created when you save the plan.
                    </span>
                    <button
                      type="button"
                      onClick={removeExtra}
                      className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
                    >
                      <X className="h-3 w-3" /> Remove
                    </button>
                  </div>
                  <div className="grid gap-3 text-sm sm:grid-cols-3">
                    <label className="space-y-1">
                      <span className="text-xs text-muted-foreground">Title</span>
                      <Input value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder={NEW_TITLE[cat]} maxLength={100} className="h-9" />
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
                      {autoTotal ? (
                        <p className="flex min-h-9 items-center text-xs text-muted-foreground">
                          {formatWeight(newWeight)} each in this plan. This class shares {formatWeight(autoTotal)} absolutes across all{" "}
                          {catLabel}.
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
                  {extraError ? (
                    <p className="text-xs text-destructive">{extraError}</p>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      Every student gets a mark in it, at least enough that their total doesn&apos;t drop. Untick it to give
                      only that, or keep it ticked to spread extra marks over it too.
                    </p>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2 text-xs">
                {picked.size === 0 ? (
                  <span className="text-destructive">Pick at least one assessment.</span>
                ) : pickedChanged ? (
                  <span className="text-amber-700 dark:text-amber-400">Your choice isn&apos;t in the plan yet. Press Apply to all students to use it.</span>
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
            <p className="text-xs text-muted-foreground">
              Limits: absent or missing marks never get extra marks. Quizzes dropped by best-of can get extra marks and may then
              count. Nobody passes the top score on an assessment unless the student with the top score gets more too.
              Below-average students never get full marks and stay {formatWeight(bufferNum)} under the top score.
              {raiseNum ? ` No assessment gains more than ${formatWeight(raiseNum)}% of its total.` : ""} Marks you type yourself
              only have to be between the original and the max.
            </p>
            {bestOfDiffers && (
              <p className="text-xs text-amber-700 dark:text-amber-400">
                This plan uses a different best-of from the class setting. &quot;Now&quot; and &quot;After&quot; follow the
                plan&apos;s best-of; students&apos; real totals follow the class setting until you change it on the Sections page.
              </p>
            )}

            {plan && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="rounded-full bg-primary/10 px-2.5 py-1 font-medium">
                    New class average: {formatWeight(newAvg)} / {formatWeight(planPossible)} ({formatWeight((newAvg / planPossible) * 100)}%)
                  </span>
                  {method === "flat" && (
                    <span className="rounded-full bg-muted px-2.5 py-1">
                      Bonus: +{formatWeight(plan.strength)} absolutes each{fixedMode ? "" : " (worked out from the target)"}
                    </span>
                  )}
                  <span className="rounded-full bg-muted px-2.5 py-1">
                    {changes.length} mark{changes.length === 1 ? "" : "s"} raised
                    {extraActive ? ` · ${newTitleClean} for ${newMarks.length}` : ""} · {changedStudents} student
                    {changedStudents === 1 ? "" : "s"}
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
                  {!plan.reachable && !fixedMode && (
                    <span className="text-xs text-amber-700 dark:text-amber-400">
                      The target can&apos;t be reached with these limits. This is the closest it gets.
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
                          const off = r.edited && Math.abs(r.after - r.planned) > 0.05;
                          const itemById = new Map(r.items.map((i) => [i.id, i]));
                          const skippedById = new Map(r.skipped.map((x) => [x.id, x.reason]));
                          const shownIds = allIds.filter((id) => chosenSet.has(id));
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
                                            <th className="tams-numeral">Plan limit</th>
                                            <th className="tams-numeral">Max</th>
                                          </tr>
                                        </thead>
                                        <tbody>
                                          {shownIds.map((id) => {
                                            const i = itemById.get(id);
                                            if (!i) {
                                              const reason = skippedById.get(id);
                                              return (
                                                <tr key={id} className="text-muted-foreground">
                                                  <td>{titleOf.get(id)}</td>
                                                  <td className="tams-numeral">—</td>
                                                  <td className="tams-numeral text-xs" colSpan={2}>
                                                    {reason === "absent" ? "No mark (absent), so no extra marks" : "Can't get extra marks"}
                                                  </td>
                                                  <td className="tams-numeral">{totalOfId.get(id)}</td>
                                                </tr>
                                              );
                                            }
                                            const key = `${r.roll}:${i.id}`;
                                            const value = r.values.get(i.id) ?? i.base;
                                            const isHand = activeEdits.get(r.roll)?.has(i.id);
                                            return (
                                              <tr key={id}>
                                                <td>
                                                  {titleOf.get(id)}
                                                  {i.isNew && (
                                                    <span className="ml-1 text-xs text-muted-foreground">from {formatWeight(i.base)}</span>
                                                  )}
                                                </td>
                                                <td className="tams-numeral">{i.isNew ? "new" : formatWeight(i.original)}</td>
                                                <td className="tams-numeral">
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
                                                    className={cn(
                                                      "ml-auto h-8 w-24 text-right font-mono",
                                                      isHand && "border-primary",
                                                      value > i.base && "text-primary"
                                                    )}
                                                  />
                                                  {fieldErrors[key] && <span className="mt-0.5 block text-xs text-destructive">{fieldErrors[key]}</span>}
                                                </td>
                                                <td
                                                  className="tams-numeral text-muted-foreground"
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
                                                  {formatWeight(i.cap)}
                                                </td>
                                                <td className="tams-numeral text-muted-foreground">{totalOfId.get(id)}</td>
                                              </tr>
                                            );
                                          })}
                                        </tbody>
                                      </table>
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
                    {pickedChanged ? "Apply your choice of assessments first." : "This is only a plan. The real marks don't change until you save them."}
                  </p>
                  <Button variant="outline" onClick={resetAll} disabled={editCount === 0}>
                    <RotateCcw className="mr-1 h-3.5 w-3.5" /> Reset all to suggested
                  </Button>
                  <Button onClick={() => setConfirmOpen(true)} disabled={nothingToSave || saving || pickedChanged}>
                    Save marks…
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
                You typed in new marks yourself for {editedStudents.length} student{editedStudents.length === 1 ? "" : "s"}. Keep
                them and re-plan everyone else, or replace them with the new plan too?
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
                You typed in marks yourself for {activeEdits.size} student{activeEdits.size === 1 ? "" : "s"}. Importing replaces the whole plan, so those
                marks will be lost. Use Save plan first if you want to keep them.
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
                {changes.length > 0 &&
                  `This raises ${changes.length} mark${changes.length === 1 ? "" : "s"} in ${classLabel}. `}
                {extraActive &&
                  newMarks.length > 0 &&
                  `It adds a new ${SINGULAR[cat]} "${newTitleClean}" (out of ${formatWeight(newTotal)}) with a mark for ${newMarks.length} student${newMarks.length === 1 ? "" : "s"}${
                    autoTotal
                      ? `; with the class's best-of every ${SINGULAR[cat]} becomes worth ${formatWeight(realNewWeight)} absolutes`
                      : `, worth ${formatWeight(realNewWeight)} absolutes`
                  }. `}
                The class average for {catLabel} becomes {formatWeight(newAvg)} / {formatWeight(planPossible)}. Students will see their
                new marks and get a &quot;New marks&quot; notice. The next sync also sends them to the Google Sheet.
                {bestOfDiffers && (
                  <span className="mt-2 block text-amber-700 dark:text-amber-400">
                    Your plan uses a different best-of from the class setting. The marks are saved, but students&apos; real totals use
                    the class setting until you change it on the Sections page. The class setting is not changed.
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
                  To keep this plan, press Save plan first. After reloading, use Import plan and it will be worked out again with the new marks.
                </p>
              )}
              <div className="flex justify-end gap-2">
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
      </CardContent>
    </Card>
  );
}
