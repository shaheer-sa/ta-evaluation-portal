// Curve planner maths: works out extra marks so a class reaches a target
// average. Two ways:
//   raise  — add marks on existing assessments (buildPlan)
//   bonus  — add one new assessment and fill in its marks (buildBonusPlan)
// Pure functions, no database: the Analytics page plans, nothing is saved here.

export type CurveMethod = "fair" | "flat" | "scale";

export type CurveAssessment = {
  id: string;
  title: string;
  type: string;
  total: number; // raw max marks
  weight: number; // absolutes it's worth
};

// roll -> assessment id -> mark
export type CurveMarks = Map<string, Map<string, { score: number | null; counted: boolean }>>;

export type CurveOptions = {
  method: CurveMethod;
  targetPct: number; // wanted class average, % of what the category is worth
  includeAbove: boolean; // also give something to students already at/above the target
  applyBestOf: boolean;
  step: number; // round new marks to this (0.5, 1, 0.01)
  // only these assessments get extra marks (null = all of them)
  allowed?: Set<string> | null;
  // "same bonus": give exactly this many absolutes to everyone instead of aiming for a target
  fixedBonus?: number | null;
  // below-average students stay at least this many marks under an assessment's top score
  buffer?: number;
};

export type PlanItem = {
  id: string;
  original: number;
  suggested: number;
  cap: number; // highest mark the rules allow for this student here
  capReason: "max" | "top" | "below";
};

export type StudentPlan = {
  roll: string;
  name: string;
  current: number; // absolutes now
  planned: number; // absolutes the plan aims for
  below: boolean; // below the class average now
  items: PlanItem[];
};

export type CurvePlan = {
  possible: number;
  currentAvg: number;
  targetAvg: number;
  reachable: boolean; // false: the rules / full marks stop the class reaching the target
  strength: number; // the method's amount, e.g. the same-bonus in absolutes
  students: StudentPlan[];
};

const round = (v: number, step: number) => Math.round(v / step) * step;
const clean = (v: number) => Math.round(v * 10000) / 10000;

/** absolutes a student has in these assessments (best-of from the saved "counted" flags) */
export function totalFor(
  roll: string,
  assessments: CurveAssessment[],
  marks: CurveMarks,
  applyBestOf: boolean,
  override?: Map<string, number>
) {
  let sum = 0;
  const mine = marks.get(roll);
  for (const a of assessments) {
    const m = mine?.get(a.id);
    if (!m || m.score === null || !a.total) continue;
    if (applyBestOf && !m.counted) continue;
    const score = override?.get(a.id) ?? m.score;
    sum += (score / a.total) * a.weight;
  }
  return sum;
}

/**
 * Split `bonus` absolutes over the student's assessments: each gets a share of
 * its room up to its cap (more goes where more was lost). Only the marks being
 * added are rounded. `locked` = marks the TA typed in; the rest re-balance.
 */
export function splitBonus(
  items: CurveAssessment[],
  originals: Map<string, number>,
  bonus: number,
  step: number,
  locked: Map<string, number> = new Map(),
  caps?: Map<string, number>
): Map<string, number> {
  const out = new Map<string, number>();
  const capOf = (a: CurveAssessment) =>
    Math.max(originals.get(a.id) ?? 0, Math.min(a.total, caps?.get(a.id) ?? a.total));
  let left = bonus;
  for (const a of items) {
    const orig = originals.get(a.id) ?? 0;
    if (locked.has(a.id)) {
      const v = locked.get(a.id) as number;
      out.set(a.id, v);
      left -= ((v - orig) / a.total) * a.weight;
    }
  }
  const free = items.filter((a) => !locked.has(a.id));
  const roomOf = (a: CurveAssessment) => ((capOf(a) - (originals.get(a.id) ?? 0)) / a.total) * a.weight;
  const room = free.reduce((s, a) => s + roomOf(a), 0);
  const share = room > 0 ? Math.max(0, Math.min(1, left / room)) : 0;
  for (const a of free) {
    const orig = originals.get(a.id) ?? 0;
    const cap = capOf(a);
    // never below the original; rounding up can't pass the cap (round down instead)
    let added = Math.max(0, round(share * (cap - orig), step));
    if (orig + added > cap + 1e-9) added = Math.max(0, Math.floor((cap - orig) / step + 1e-9) * step);
    out.set(a.id, clean(orig + added));
  }
  return out;
}

/** how much a student's total moves for the method at strength p */
function methodTotal(current: number, p: number, possible: number, method: CurveMethod) {
  if (method === "fair") return current + p * (possible - current); // same share of what they're missing
  if (method === "flat") return current + p; // same absolutes for everyone
  return current * (1 + p); // same factor
}

/** shared: find the method strength that reaches the target (or use the set bonus) */
function solveAndBuild<R, B extends { avg: number; ok: boolean }>(
  rows: R[],
  targetAvg: number,
  currentAvg: number,
  possible: number,
  opts: CurveOptions,
  newTotal: (r: R, p: number) => number,
  build: (p: number, ok: boolean) => B
): { best: B; p: number } {
  const n = rows.length;
  const avgAt = (p: number) => (n ? rows.reduce((s, r) => s + newTotal(r, p), 0) / n : 0);
  const hi = opts.method === "fair" ? 1 : opts.method === "flat" ? possible : 50;

  if (opts.fixedBonus !== null && opts.fixedBonus !== undefined) {
    const p = Math.max(0, Math.min(possible, opts.fixedBonus));
    return { best: build(p, true), p };
  }

  const solve = (aim: number) => {
    if (aim <= currentAvg + 1e-9) return { p: 0, ok: true };
    if (avgAt(hi) < aim - 1e-6) return { p: hi, ok: false };
    let lo = 0;
    let top = hi;
    for (let i = 0; i < 60; i++) {
      const mid = (lo + top) / 2;
      if (avgAt(mid) < aim) lo = mid;
      else top = mid;
    }
    return { p: top, ok: true };
  };

  // rounding, the limits and "nobody passes someone ahead" can land a bit short
  // of the target, so aim a little higher and try again (a few times at most)
  let aim = targetAvg;
  let s = solve(aim);
  let best = build(s.p, s.ok);
  let bestP = s.p;
  for (let i = 0; i < 6 && targetAvg > currentAvg && best.avg < targetAvg - 1e-6 && best.ok; i++) {
    aim += targetAvg - best.avg;
    s = solve(aim);
    const next = build(s.p, s.ok);
    if (next.avg > best.avg + 1e-9) {
      best = next;
      bestP = s.p;
    }
    if (!next.ok) break;
  }
  return { best, p: bestP };
}

type OrderRow = {
  r: { roll: string; current: number; items: CurveAssessment[]; originals: Map<string, number>; caps: Map<string, number> };
  planned: number;
  split: Map<string, number>;
};

/**
 * Rounding can nudge a student a little past someone who was ahead of them.
 * Going from the top, nobody may end above anyone who started above them.
 */
function keepOrder(results: OrderRow[], totalOf: (roll: string, split: Map<string, number>) => number, step: number) {
  const order = [...results].sort((x, y) => y.r.current - x.r.current);
  let ceiling = Infinity;
  for (let i = 0; i < order.length; ) {
    let j = i;
    while (j < order.length && Math.abs(order[j].r.current - order[i].r.current) < 1e-9) j++;
    const group = order.slice(i, j);
    for (const g of group) {
      if (totalOf(g.r.roll, g.split) <= ceiling + 1e-9) continue;
      let lo = 0;
      let top = g.planned - g.r.current;
      let best = splitBonus(g.r.items, g.r.originals, 0, step, new Map(), g.r.caps);
      for (let k = 0; k < 40; k++) {
        const mid = (lo + top) / 2;
        const trial = splitBonus(g.r.items, g.r.originals, mid, step, new Map(), g.r.caps);
        if (totalOf(g.r.roll, trial) <= ceiling + 1e-9) {
          lo = mid;
          best = trial;
        } else top = mid;
      }
      g.split = best;
      g.planned = totalOf(g.r.roll, best);
    }
    for (const g of group) ceiling = Math.min(ceiling, totalOf(g.r.roll, g.split));
    i = j;
  }
}

// ─────────────────────────────── raise existing marks

export function buildPlan(
  students: { roll: string; name: string }[],
  assessments: CurveAssessment[],
  marks: CurveMarks,
  possible: number,
  opts: CurveOptions
): CurvePlan {
  const buffer = Math.max(0, opts.buffer ?? 0);
  const n = students.length;
  const current = new Map(students.map((s) => [s.roll, totalFor(s.roll, assessments, marks, opts.applyBestOf)]));
  const currentAvg = n ? [...current.values()].reduce((s, v) => s + v, 0) / n : 0;
  const targetAvg = (Math.max(0, Math.min(100, opts.targetPct)) / 100) * possible;
  const fixed = opts.fixedBonus !== null && opts.fixedBonus !== undefined;

  // the class's top score on each assessment
  const top = new Map<string, number>();
  for (const a of assessments) {
    let t = 0;
    for (const s of students) {
      const v = marks.get(s.roll)?.get(a.id)?.score;
      if (v !== null && v !== undefined && v > t) t = v;
    }
    top.set(a.id, t);
  }

  // assessments a student can get extra marks on: has a mark, it counts, the TA ticked it
  const eligible = (roll: string) => {
    const mine = marks.get(roll);
    return assessments.filter((a) => {
      if (opts.allowed && !opts.allowed.has(a.id)) return false;
      const m = mine?.get(a.id);
      return !!m && m.score !== null && a.total > 0 && a.weight > 0 && (!opts.applyBestOf || m.counted);
    });
  };

  // the limits for one student on one assessment. `topNow` = the top score after
  // the plan (a top scorer who gets more lets others go up to that, not past it)
  const capFor = (roll: string, a: CurveAssessment, below: boolean, topNow: Map<string, number>) => {
    const orig = marks.get(roll)?.get(a.id)?.score ?? 0;
    const t = top.get(a.id) ?? 0;
    let cap: number;
    let reason: PlanItem["capReason"];
    if (below) {
      // below average: never full marks, and stay `buffer` under the top score
      cap = Math.min(t - buffer, a.total - opts.step);
      reason = "below";
    } else if (orig >= t - 1e-9) {
      cap = a.total; // they have the top score: only the max limits them
      reason = "max";
    } else {
      cap = topNow.get(a.id) ?? t; // can reach the top score, not pass it
      reason = "top";
    }
    return { cap: clean(Math.max(orig, Math.min(a.total, cap))), reason };
  };

  const run = (topNow: Map<string, number>) => {
    const rows = students.map((s) => {
      const cur = current.get(s.roll) ?? 0;
      const below = cur < currentAvg - 1e-9;
      const items = eligible(s.roll);
      const caps = new Map<string, number>();
      const reasons = new Map<string, PlanItem["capReason"]>();
      for (const a of items) {
        const c = capFor(s.roll, a, below, topNow);
        caps.set(a.id, c.cap);
        reasons.set(a.id, c.reason);
      }
      const originals = new Map(items.map((a) => [a.id, marks.get(s.roll)?.get(a.id)?.score ?? 0]));
      const room = items.reduce(
        (sum, a) => sum + (((caps.get(a.id) ?? 0) - (originals.get(a.id) ?? 0)) / a.total) * a.weight,
        0
      );
      return { ...s, current: cur, below, items, caps, reasons, originals, room };
    });

    const newTotal = (r: (typeof rows)[number], p: number) => {
      if (!fixed && !opts.includeAbove && r.current >= targetAvg) return r.current;
      return Math.min(r.current + r.room, Math.max(r.current, methodTotal(r.current, p, possible, opts.method)));
    };
    const totalOf = (roll: string, split: Map<string, number>) =>
      totalFor(roll, assessments, marks, opts.applyBestOf, split);

    const build = (p: number, ok: boolean) => {
      const results = rows.map((r) => {
        const planned = newTotal(r, p);
        const split = splitBonus(r.items, r.originals, planned - r.current, opts.step, new Map(), r.caps);
        return { r, planned, split };
      });
      // final checks, repeated until nothing moves (each step only lowers marks):
      // nobody passes the top scorer's mark on an assessment, and (fair) the order holds
      for (let pass = 0; pass < 6; pass++) {
        let changed = false;
        const topNew = new Map<string, number>();
        for (const g of results) {
          for (const a of g.r.items) {
            if (g.r.reasons.get(a.id) !== "max") continue;
            const v = g.split.get(a.id) ?? 0;
            topNew.set(a.id, Math.max(topNew.get(a.id) ?? top.get(a.id) ?? 0, v));
          }
        }
        for (const g of results) {
          for (const a of g.r.items) {
            if (g.r.reasons.get(a.id) === "max") continue;
            const limit = Math.max(g.r.originals.get(a.id) ?? 0, topNew.get(a.id) ?? top.get(a.id) ?? 0);
            const v = g.split.get(a.id) ?? 0;
            if (v > limit + 1e-9) {
              g.split.set(a.id, clean(limit));
              g.planned = totalOf(g.r.roll, g.split);
              changed = true;
            }
          }
        }
        if (opts.method === "fair") {
          const before = results.map((g) => totalOf(g.r.roll, g.split));
          keepOrder(results, totalOf, opts.step);
          if (results.some((g, i) => Math.abs(totalOf(g.r.roll, g.split) - before[i]) > 1e-9)) changed = true;
        }
        if (!changed) break;
      }
      const avg = n ? results.reduce((s, g) => s + totalOf(g.r.roll, g.split), 0) / n : 0;
      return { results, avg, ok };
    };
    return solveAndBuild(rows, targetAvg, currentAvg, possible, opts, newTotal, build);
  };

  // a top scorer who gets more lets the others reach that new top: re-plan a few times
  let topNow = new Map(top);
  let out = run(topNow);
  for (let i = 0; i < 3; i++) {
    const next = new Map(top);
    for (const g of out.best.results) {
      for (const a of g.r.items) {
        if (g.r.reasons.get(a.id) !== "max") continue;
        const v = g.split.get(a.id) ?? 0;
        if (v > (next.get(a.id) ?? 0) + 1e-9) next.set(a.id, v);
      }
    }
    let moved = false;
    for (const [id, v] of next) if (Math.abs(v - (topNow.get(id) ?? 0)) > 1e-9) moved = true;
    if (!moved) break;
    topNow = next;
    out = run(topNow);
  }

  const { best, p } = out;
  const reachable = fixed || targetAvg <= currentAvg + 1e-9 || best.avg >= targetAvg - 0.005 * possible;
  return {
    possible,
    currentAvg,
    targetAvg,
    reachable,
    strength: p,
    students: best.results.map(({ r, planned, split }) => ({
      roll: r.roll,
      name: r.name,
      current: r.current,
      planned,
      below: r.below,
      items: r.items.map((a) => ({
        id: a.id,
        original: r.originals.get(a.id) ?? 0,
        suggested: split.get(a.id) ?? r.originals.get(a.id) ?? 0,
        cap: r.caps.get(a.id) ?? a.total,
        capReason: r.reasons.get(a.id) ?? "max",
      })),
    })),
  };
}

// ─────────────────────────────── add a new (bonus) assessment

export type BonusSetup = {
  total: number; // out of
  // weight of each existing assessment of this type once the new one is added
  // (classes with a total weight for the type share it again, e.g. 15 / 7 each)
  weightOf: (id: string) => number;
  extraWeight: number;
  bestOf: number | null; // best-of for this type, if applied
};

export type BonusStudent = {
  roll: string;
  name: string;
  current: number; // absolutes now (before the new assessment)
  planned: number;
  below: boolean;
  keep: number; // smallest new mark that keeps their total from dropping
  cap: number; // highest new mark the rules allow
  score: number; // suggested new mark
};

export type BonusPlan = {
  possible: number; // what the type is worth once the new assessment is added
  currentAvg: number;
  targetAvg: number;
  reachable: boolean;
  strength: number;
  students: BonusStudent[];
};

/** total for one student once the new assessment (score `s`) is added, best-of worked out again */
export function bonusTotal(
  roll: string,
  existing: CurveAssessment[],
  marks: CurveMarks,
  setup: BonusSetup,
  s: number | null
) {
  const entries: { pct: number; w: number; order: number }[] = [];
  existing.forEach((a, i) => {
    const v = marks.get(roll)?.get(a.id)?.score;
    if (v === null || v === undefined || !a.total) return;
    entries.push({ pct: v / a.total, w: setup.weightOf(a.id), order: i });
  });
  if (s !== null) entries.push({ pct: s / setup.total, w: setup.extraWeight, order: existing.length });
  // same order as the database: best percentage first, older first on ties
  entries.sort((x, y) => y.pct - x.pct || x.order - y.order);
  const counted = setup.bestOf && setup.bestOf < entries.length ? entries.slice(0, setup.bestOf) : entries;
  return counted.reduce((sum, e) => sum + e.pct * e.w, 0);
}

export function buildBonusPlan(
  students: { roll: string; name: string }[],
  existing: CurveAssessment[],
  marks: CurveMarks,
  setup: BonusSetup,
  currentOf: Map<string, number>,
  possible: number,
  opts: CurveOptions
): BonusPlan {
  const buffer = Math.max(0, opts.buffer ?? 0);
  const n = students.length;
  const currentAvg = n ? students.reduce((s, st) => s + (currentOf.get(st.roll) ?? 0), 0) / n : 0;
  const targetAvg = (Math.max(0, Math.min(100, opts.targetPct)) / 100) * possible;
  const fixed = opts.fixedBonus !== null && opts.fixedBonus !== undefined;
  const T = setup.total;
  const step = opts.step;
  const totalAt = (roll: string, s: number) => bonusTotal(roll, existing, marks, setup, s);

  // smallest mark (on the step grid) that gets the student to at least `want`
  const scoreFor = (roll: string, want: number, lo: number, hi: number) => {
    if (totalAt(roll, hi) < want - 1e-9) return hi;
    let a = lo;
    let b = hi;
    for (let i = 0; i < 40; i++) {
      const mid = (a + b) / 2;
      if (totalAt(roll, mid) < want - 1e-9) a = mid;
      else b = mid;
    }
    return Math.min(hi, Math.max(lo, Math.ceil(b / step - 1e-9) * step));
  };

  const rows = students.map((st) => {
    const cur = currentOf.get(st.roll) ?? 0;
    const below = cur < currentAvg - 1e-9;
    // adding an assessment must never lower anyone's total
    const keep = clean(scoreFor(st.roll, cur, 0, T));
    // below average: never full marks, and `buffer` under the top
    const rawCap = below ? Math.min(T - buffer, T - step) : T;
    const cap = clean(Math.max(keep, Math.max(0, rawCap)));
    return { ...st, current: cur, below, keep, cap, room: totalAt(st.roll, cap) - cur };
  });

  const newTotal = (r: (typeof rows)[number], p: number) => {
    if (!fixed && !opts.includeAbove && r.current >= targetAvg) return r.current;
    return Math.min(r.current + r.room, Math.max(r.current, methodTotal(r.current, p, possible, opts.method)));
  };

  const build = (p: number, ok: boolean) => {
    const results = rows.map((r) => {
      const planned = newTotal(r, p);
      const score = clean(scoreFor(r.roll, planned, r.keep, r.cap));
      return { r, planned, score };
    });
    if (opts.method === "fair") {
      // nobody ends above someone who started above them
      const order = [...results].sort((x, y) => y.r.current - x.r.current);
      let ceiling = Infinity;
      for (let i = 0; i < order.length; ) {
        let j = i;
        while (j < order.length && Math.abs(order[j].r.current - order[i].r.current) < 1e-9) j++;
        const group = order.slice(i, j);
        for (const g of group) {
          while (g.score - step >= g.r.keep - 1e-9 && totalAt(g.r.roll, g.score) > ceiling + 1e-9) {
            g.score = clean(g.score - step);
          }
          g.planned = totalAt(g.r.roll, g.score);
        }
        for (const g of group) ceiling = Math.min(ceiling, totalAt(g.r.roll, g.score));
        i = j;
      }
    }
    const avg = n ? results.reduce((s, g) => s + totalAt(g.r.roll, g.score), 0) / n : 0;
    return { results, avg, ok };
  };

  const { best, p } = solveAndBuild(rows, targetAvg, currentAvg, possible, opts, newTotal, build);
  const reachable = fixed || targetAvg <= currentAvg + 1e-9 || best.avg >= targetAvg - 0.005 * possible;
  return {
    possible,
    currentAvg,
    targetAvg,
    reachable,
    strength: p,
    students: best.results.map(({ r, planned, score }) => ({
      roll: r.roll,
      name: r.name,
      current: r.current,
      planned,
      below: r.below,
      keep: r.keep,
      cap: r.cap,
      score,
    })),
  };
}
