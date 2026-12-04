// Curve planner maths: works out extra marks so a class reaches a target average.
// Extra marks go on the assessments the TA ticks, and optionally on one new
// "planning" assessment that's added for the plan. Best-of is worked out live
// (adding marks or a new assessment can change which ones count).
// Pure functions, no database: the Analytics page plans, nothing is saved here.

export type CurveMethod = "fair" | "flat" | "scale";

export type CurveAssessment = {
  id: string;
  title: string;
  type: string;
  total: number; // raw max marks
  weight: number; // absolutes it's worth
};

// roll -> assessment id -> mark (null = no mark / absent)
export type CurveScores = Map<string, Map<string, number | null>>;

export type CurveOptions = {
  method: CurveMethod;
  targetPct: number; // wanted class average, % of what the category is worth
  includeAbove: boolean; // also give something to students already at/above the target
  step: number; // round new marks to this (0.5, 1, 0.01)
  fixedBonus?: number | null; // "same bonus": exactly this many absolutes, no target
  buffer?: number; // below-average students stay this many marks under the top score
  // the most one existing assessment can gain, as a % of its total (null = no limit)
  maxRaisePct?: number | null;
};

export type CurveSetup = {
  existing: CurveAssessment[]; // oldest first, weights as they are now
  bestOf: Record<string, number | null>; // per type, for planning (null = all count)
  allowed: Set<string>; // ticked: these can get extra marks
  // new assessments added for the plan (empty = none)
  extras?: { id: string; title: string; type: string; total: number; weight: number }[];
  // weights of the existing ones once `extras` are added (classes that share a total re-split it)
  weightAfter?: (a: CurveAssessment) => number;
};

export type SkipReason = "absent";

export type PlanItem = {
  id: string;
  isNew: boolean; // a planning assessment
  original: number | null; // null for a new one
  base: number; // where extra marks start from (new ones: enough that the total doesn't drop)
  suggested: number;
  cap: number; // highest mark the rules allow
  capReason: "max" | "top" | "below" | "raise";
};

export type StudentPlan = {
  roll: string;
  name: string;
  current: number; // absolutes now
  planned: number; // absolutes the plan aims for
  below: boolean; // below the class average now
  extraBase: Map<string, number>; // each new assessment's starting mark (together enough that the total doesn't drop)
  items: PlanItem[]; // can get extra marks
  skipped: { id: string; reason: SkipReason }[]; // ticked but can't (shown greyed)
};

export type CurvePlan = {
  possible: number; // what the category is worth (after adding the new one, if any)
  currentAvg: number;
  targetAvg: number;
  reachable: boolean;
  strength: number; // the method's amount, e.g. the same-bonus in absolutes
  students: StudentPlan[];
  // re-plan one student around marks the TA typed in, keeping their planned total
  refit: (roll: string, locked: Map<string, number>) => Map<string, number>;
  // a student's total for a set of marks (new marks override the originals)
  totalOf: (roll: string, values: Map<string, number>) => number;
};

const round = (v: number, step: number) => Math.round(v / step) * step;
const clean = (v: number) => Math.round(v * 10000) / 10000;

/** total for a list of (assessment, score), best-of worked out per type (database order) */
function dynamicTotal(
  entries: { a: CurveAssessment; weight: number; score: number | null; order: number }[],
  bestOf: Record<string, number | null>
) {
  const byType = new Map<string, { pct: number; w: number; order: number }[]>();
  for (const e of entries) {
    if (e.score === null || !e.a.total) continue;
    const list = byType.get(e.a.type) || [];
    list.push({ pct: e.score / e.a.total, w: e.weight, order: e.order });
    byType.set(e.a.type, list);
  }
  let sum = 0;
  for (const [type, list] of byType) {
    list.sort((x, y) => y.pct - x.pct || x.order - y.order);
    const k = bestOf[type];
    const counted = k && k < list.length ? list.slice(0, k) : list;
    for (const e of counted) sum += e.pct * e.w;
  }
  return sum;
}

/**
 * Split `bonus` absolutes over items: each gets a share of its room up to its cap
 * (more goes where more was lost). Only the marks being added are rounded.
 * `locked` = marks the TA typed in; they're kept as they are.
 */
export function splitBonus(
  items: { id: string; total: number; weight: number }[],
  base: Map<string, number>,
  bonus: number,
  step: number,
  locked: Map<string, number> = new Map(),
  caps?: Map<string, number>
): Map<string, number> {
  const out = new Map<string, number>();
  const capOf = (a: { id: string; total: number }) => Math.max(base.get(a.id) ?? 0, Math.min(a.total, caps?.get(a.id) ?? a.total));
  let left = bonus;
  for (const a of items) {
    if (!locked.has(a.id)) continue;
    const v = locked.get(a.id) as number;
    out.set(a.id, v);
    left -= ((v - (base.get(a.id) ?? 0)) / a.total) * a.weight;
  }
  const free = items.filter((a) => !locked.has(a.id));
  const roomOf = (a: { id: string; total: number; weight: number }) => ((capOf(a) - (base.get(a.id) ?? 0)) / a.total) * a.weight;
  const room = free.reduce((s, a) => s + roomOf(a), 0);
  const share = room > 0 ? Math.max(0, Math.min(1, left / room)) : 0;
  for (const a of free) {
    const b = base.get(a.id) ?? 0;
    const cap = capOf(a);
    let added = Math.max(0, round(share * (cap - b), step));
    if (b + added > cap + 1e-9) added = Math.max(0, Math.floor((cap - b) / step + 1e-9) * step);
    out.set(a.id, clean(b + added));
  }
  return out;
}

function methodTotal(current: number, p: number, possible: number, method: CurveMethod) {
  if (method === "fair") return current + p * (possible - current); // same share of what they're missing
  if (method === "flat") return current + p; // same absolutes for everyone
  return current * (1 + p); // same factor
}

/** how much a type is worth: the best-of heaviest weights of the ones that exist */
export function worth(list: { type: string; weight: number }[], bestOf: Record<string, number | null>) {
  let total = 0;
  for (const type of new Set(list.map((x) => x.type))) {
    const ws = list.filter((x) => x.type === type).map((x) => x.weight).sort((a, b) => b - a);
    const k = bestOf[type];
    total += (k && k < ws.length ? ws.slice(0, k) : ws).reduce((s, w) => s + w, 0);
  }
  return total;
}

/** each student's total now (before any extra marks), best-of worked out live */
export function totalsNow(
  students: { roll: string }[],
  scores: CurveScores,
  existing: CurveAssessment[],
  bestOf: Record<string, number | null>
) {
  return new Map(
    students.map((s) => [
      s.roll,
      dynamicTotal(
        existing.map((a, i) => ({ a, weight: a.weight, score: scores.get(s.roll)?.get(a.id) ?? null, order: i })),
        bestOf
      ),
    ])
  );
}

export function buildPlan(
  students: { roll: string; name: string }[],
  scores: CurveScores,
  setup: CurveSetup,
  opts: CurveOptions
): CurvePlan {
  const step = opts.step;
  const buffer = Math.max(0, opts.buffer ?? 0);
  const fixed = opts.fixedBonus !== null && opts.fixedBonus !== undefined;
  const extras: CurveAssessment[] = (setup.extras ?? []).map((e) => ({ id: e.id, title: e.title, type: e.type, total: e.total, weight: e.weight }));
  const isNew = (id: string) => extras.some((e) => e.id === id);
  const after = [...setup.existing, ...extras];
  const wAfter = (a: CurveAssessment) => (isNew(a.id) ? a.weight : setup.weightAfter ? setup.weightAfter(a) : a.weight);
  const itemOf = new Map(after.map((a) => [a.id, { id: a.id, total: a.total, weight: wAfter(a) }]));
  const n = students.length;

  const orig = (roll: string, id: string) => scores.get(roll)?.get(id) ?? null;
  const totalNow = (roll: string) =>
    dynamicTotal(
      setup.existing.map((a, i) => ({ a, weight: a.weight, score: orig(roll, a.id), order: i })),
      setup.bestOf
    );
  const totalAfter = (roll: string, values: Map<string, number>) =>
    dynamicTotal(
      after.map((a, i) => ({
        a,
        weight: wAfter(a),
        score: values.has(a.id) ? (values.get(a.id) as number) : isNew(a.id) ? null : orig(roll, a.id),
        order: i,
      })),
      setup.bestOf
    );

  const possible = worth(after.map((a) => ({ type: a.type, weight: wAfter(a) })), setup.bestOf);
  const current = new Map(students.map((s) => [s.roll, totalNow(s.roll)]));
  const currentAvg = n ? [...current.values()].reduce((s, v) => s + v, 0) / n : 0;
  const targetAvg = (Math.max(0, Math.min(100, opts.targetPct)) / 100) * possible;

  // class top score on each existing assessment
  const top = new Map<string, number>();
  for (const a of setup.existing) {
    let t = 0;
    for (const s of students) {
      const v = orig(s.roll, a.id);
      if (v !== null && v > t) t = v;
    }
    top.set(a.id, t);
  }

  const run = (topNow: Map<string, number>) => {
    const rows = students.map((s) => {
      const cur = current.get(s.roll) ?? 0;
      const below = cur < currentAvg - 1e-9;
      const base = new Map<string, number>();
      for (const a of setup.existing) {
        const v = orig(s.roll, a.id);
        if (v !== null) base.set(a.id, v);
      }
      // the new assessments: all at the same share of their total, at least enough
      // that adding them never lowers the total (rounded up, so it never drops)
      if (extras.length > 0) {
        const at = (f: number) => totalAfter(s.roll, new Map(extras.map((e) => [e.id, f * e.total])));
        let f = 0;
        if (at(0) < cur - 1e-9) {
          let lo = 0;
          let hi = 1;
          for (let i = 0; i < 40; i++) {
            const mid = (lo + hi) / 2;
            if (at(mid) < cur - 1e-9) lo = mid;
            else hi = mid;
          }
          f = hi;
        }
        for (const e of extras) base.set(e.id, clean(Math.min(e.total, Math.ceil((f * e.total) / step - 1e-9) * step)));
      }

      // which ticked assessments can get extra marks (absent / no mark can't)
      const items: CurveAssessment[] = [];
      const skipped: { id: string; reason: SkipReason }[] = [];
      for (const a of after) {
        if (!setup.allowed.has(a.id)) continue;
        if (isNew(a.id)) {
          items.push(a); // a new one can always get marks (it may start to count)
          continue;
        }
        // a quiz dropped by best-of can still get marks: raised enough, it starts to count
        if (!base.has(a.id)) skipped.push({ id: a.id, reason: "absent" });
        else if (a.total > 0 && wAfter(a) > 0) items.push(a);
      }

      // limits per item
      const caps = new Map<string, number>();
      const reasons = new Map<string, PlanItem["capReason"]>();
      for (const a of items) {
        const b = base.get(a.id) ?? 0;
        let cap: number;
        let reason: PlanItem["capReason"];
        if (isNew(a.id)) {
          cap = below ? Math.min(a.total - buffer, a.total - step) : a.total;
          reason = below ? "below" : "max";
        } else {
          const t = top.get(a.id) ?? 0;
          if (below) {
            cap = Math.min(t - buffer, a.total - step); // never full marks, `buffer` under the top
            reason = "below";
          } else if (b >= t - 1e-9) {
            cap = a.total; // has the top score
            reason = "max";
          } else {
            cap = topNow.get(a.id) ?? t; // up to the top score, not past it
            reason = "top";
          }
        }
        // no big jumps: an existing mark can gain at most maxRaisePct% of the total
        if (!isNew(a.id) && opts.maxRaisePct) {
          const most = b + (opts.maxRaisePct / 100) * a.total;
          if (most < cap - 1e-9) {
            cap = most;
            reason = "raise";
          }
        }
        caps.set(a.id, clean(Math.max(b, Math.min(a.total, cap))));
        reasons.set(a.id, reason);
      }
      const itemList = items.map((a) => itemOf.get(a.id)!);
      const baseTotal = totalAfter(s.roll, base);
      const fullTotal = totalAfter(s.roll, new Map([...base, ...caps]));
      return { ...s, current: cur, below, base, items, itemList, skipped, caps, reasons, baseTotal, fullTotal };
    });
    type Row = (typeof rows)[number];

    // marks for a student that reach `want` (as close as the limits allow)
    const alloc = (r: Row, b: number, locked: Map<string, number> = new Map()) =>
      new Map([...r.base, ...splitBonus(r.itemList, r.base, b, step, locked, r.caps)]);
    const fit = (r: Row, want: number, locked: Map<string, number> = new Map()) => {
      let best = alloc(r, 0, locked);
      if (totalAfter(r.roll, best) >= want - 1e-9) return best;
      const maxB = r.itemList.reduce((s, a) => s + (((r.caps.get(a.id) ?? 0) - (r.base.get(a.id) ?? 0)) / a.total) * a.weight, 0);
      let lo = 0;
      let hi = maxB;
      best = alloc(r, hi, locked);
      for (let i = 0; i < 40; i++) {
        const mid = (lo + hi) / 2;
        const trial = alloc(r, mid, locked);
        if (totalAfter(r.roll, trial) >= want - 1e-9) {
          hi = mid;
          best = trial;
        } else lo = mid;
      }
      return best;
    };
    // the most a student can have without passing `ceiling`
    const fitUnder = (r: Row, ceiling: number) => {
      let best = alloc(r, 0);
      const maxB = r.itemList.reduce((s, a) => s + (((r.caps.get(a.id) ?? 0) - (r.base.get(a.id) ?? 0)) / a.total) * a.weight, 0);
      let lo = 0;
      let hi = maxB;
      for (let i = 0; i < 40; i++) {
        const mid = (lo + hi) / 2;
        const trial = alloc(r, mid);
        if (totalAfter(r.roll, trial) <= ceiling + 1e-9) {
          lo = mid;
          best = trial;
        } else hi = mid;
      }
      return best;
    };

    const newTotal = (r: Row, p: number) => {
      if (!fixed && !opts.includeAbove && r.current >= targetAvg) return r.baseTotal;
      return Math.min(r.fullTotal, Math.max(r.baseTotal, methodTotal(r.current, p, possible, opts.method)));
    };

    const build = (p: number, ok: boolean) => {
      const results = rows.map((r) => {
        const planned = newTotal(r, p);
        return { r, planned, values: fit(r, planned) };
      });
      // with best-of, raising a lighter assessment past a heavier one's percentage makes the
      // lighter one count instead, which can LOWER the total. Never allow that: such a
      // student keeps their marks as they are (rare: only when weights differ)
      const noDrop = () => {
        let changed = false;
        for (const g of results) {
          if (totalAfter(g.r.roll, g.values) < g.r.baseTotal - 1e-9) {
            g.values = new Map(g.r.base);
            changed = true;
          }
        }
        return changed;
      };
      noDrop();
      // final checks, repeated until nothing moves (each only lowers marks):
      // nobody passes the top scorer's mark, and (fair) nobody passes someone who was ahead
      for (let pass = 0; pass < 6; pass++) {
        let changed = noDrop();
        const topNew = new Map<string, number>();
        for (const g of results)
          for (const a of g.r.items)
            if (g.r.reasons.get(a.id) === "max" && !isNew(a.id))
              topNew.set(a.id, Math.max(topNew.get(a.id) ?? top.get(a.id) ?? 0, g.values.get(a.id) ?? 0));
        for (const g of results)
          for (const a of g.r.items) {
            if (g.r.reasons.get(a.id) !== "top") continue;
            const limit = Math.max(g.r.base.get(a.id) ?? 0, topNew.get(a.id) ?? top.get(a.id) ?? 0);
            if ((g.values.get(a.id) ?? 0) > limit + 1e-9) {
              g.values.set(a.id, clean(limit));
              changed = true;
            }
          }
        if (opts.method === "fair") {
          const order = [...results].sort((x, y) => y.r.current - x.r.current);
          let ceiling = Infinity;
          for (let i = 0; i < order.length; ) {
            let j = i;
            while (j < order.length && Math.abs(order[j].r.current - order[i].r.current) < 1e-9) j++;
            const group = order.slice(i, j);
            for (const g of group) {
              if (totalAfter(g.r.roll, g.values) > ceiling + 1e-9) {
                g.values = fitUnder(g.r, ceiling);
                changed = true;
              }
            }
            for (const g of group) ceiling = Math.min(ceiling, totalAfter(g.r.roll, g.values));
            i = j;
          }
        }
        if (!changed) break;
      }
      noDrop();
      for (const g of results) g.planned = Math.min(g.planned, Math.max(totalAfter(g.r.roll, g.values), g.r.baseTotal));
      const avg = n ? results.reduce((s, g) => s + totalAfter(g.r.roll, g.values), 0) / n : 0;
      return { results, avg, ok };
    };

    // find the method strength that reaches the target (or use the set bonus)
    const avgAt = (p: number) => (n ? rows.reduce((s, r) => s + newTotal(r, p), 0) / n : 0);
    const hi = opts.method === "fair" ? 1 : opts.method === "flat" ? possible : 50;
    if (fixed) {
      const p = Math.max(0, Math.min(possible, opts.fixedBonus as number));
      return { rows, fit, ...build(p, true), p };
    }
    const solve = (aim: number) => {
      if (aim <= currentAvg + 1e-9) return { p: 0, ok: true };
      if (avgAt(hi) < aim - 1e-6) return { p: hi, ok: false };
      let lo = 0;
      let top2 = hi;
      for (let i = 0; i < 60; i++) {
        const mid = (lo + top2) / 2;
        if (avgAt(mid) < aim) lo = mid;
        else top2 = mid;
      }
      return { p: top2, ok: true };
    };
    // rounding and the limits can land a bit short, so aim a little higher (a few times)
    let aim = targetAvg;
    let sv = solve(aim);
    let best = { ...build(sv.p, sv.ok), p: sv.p };
    for (let i = 0; i < 6 && targetAvg > currentAvg && best.avg < targetAvg - 1e-6 && best.ok; i++) {
      aim += targetAvg - best.avg;
      sv = solve(aim);
      const next = { ...build(sv.p, sv.ok), p: sv.p };
      if (next.avg > best.avg + 1e-9) best = next;
      if (!next.ok) break;
    }
    return { rows, fit, ...best };
  };

  // a top scorer who gets more lets the others reach that new top: re-plan a few times
  let topNow = new Map(top);
  let out = run(topNow);
  for (let i = 0; i < 3; i++) {
    const next = new Map(top);
    for (const g of out.results)
      for (const a of g.r.items)
        if (g.r.reasons.get(a.id) === "max" && !isNew(a.id)) {
          const v = g.values.get(a.id) ?? 0;
          if (v > (next.get(a.id) ?? 0) + 1e-9) next.set(a.id, v);
        }
    let moved = false;
    for (const [id, v] of next) if (Math.abs(v - (topNow.get(id) ?? 0)) > 1e-9) moved = true;
    if (!moved) break;
    topNow = next;
    out = run(topNow);
  }

  const rowByRoll = new Map(out.rows.map((r) => [r.roll, r]));
  const plannedByRoll = new Map(out.results.map((g) => [g.r.roll, g.planned]));
  const reachable = fixed || targetAvg <= currentAvg + 1e-9 || out.avg >= targetAvg - 0.005 * possible;

  return {
    possible,
    currentAvg,
    targetAvg,
    reachable,
    strength: out.p,
    students: out.results.map(({ r, planned, values }) => ({
      roll: r.roll,
      name: r.name,
      current: r.current,
      planned,
      below: r.below,
      extraBase: new Map(extras.map((e) => [e.id, r.base.get(e.id) ?? 0])),
      skipped: r.skipped,
      items: r.items.map((a) => ({
        id: a.id,
        isNew: isNew(a.id),
        original: isNew(a.id) ? null : (r.base.get(a.id) ?? null),
        base: r.base.get(a.id) ?? 0,
        suggested: values.get(a.id) ?? r.base.get(a.id) ?? 0,
        cap: r.caps.get(a.id) ?? a.total,
        capReason: r.reasons.get(a.id) ?? "max",
      })),
    })),
    refit: (roll, locked) => {
      const r = rowByRoll.get(roll);
      if (!r) return new Map();
      return out.fit(r, plannedByRoll.get(roll) ?? r.baseTotal, locked);
    },
    // marks not given keep their starting value (the new assessment: its starting mark)
    totalOf: (roll, values) => totalAfter(roll, new Map([...(rowByRoll.get(roll)?.base ?? new Map<string, number>()), ...values])),
  };
}
