// Curve planner maths: works out extra marks so a class reaches a target
// average, and splits each student's extra marks over their assessments.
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
export type CurveMarks = Map<
  string,
  Map<string, { score: number | null; counted: boolean }>
>;

export type CurveOptions = {
  method: CurveMethod;
  targetPct: number; // wanted class average, % of what the category is worth
  includeAbove: boolean; // also give something to students already at/above the target
  applyBestOf: boolean;
  // only these assessments get extra marks (null = all of them)
  allowed?: Set<string> | null;
  step: number; // round new marks to this (0.5, 1, 0.01)
};

export type StudentPlan = {
  roll: string;
  name: string;
  current: number; // absolutes now
  planned: number; // absolutes the maths wants
  // assessments this student can get extra marks on (has a mark, and it counts)
  items: { id: string; original: number; suggested: number }[];
};

export type CurvePlan = {
  possible: number;
  currentAvg: number;
  targetAvg: number;
  reachable: boolean; // false: even the most allowed extra marks can't reach the target
  students: StudentPlan[];
};

const round = (v: number, step: number) => Math.round(v / step) * step;
const clean = (v: number) => Math.round(v * 10000) / 10000;

/** absolutes a student has in these assessments */
export function totalFor(
  roll: string,
  assessments: CurveAssessment[],
  marks: CurveMarks,
  applyBestOf: boolean,
  override?: Map<string, number>,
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

/** the assessments a student can get extra marks on */
function eligible(
  roll: string,
  assessments: CurveAssessment[],
  marks: CurveMarks,
  applyBestOf: boolean,
  allowed?: Set<string> | null,
) {
  const mine = marks.get(roll);
  return assessments.filter((a) => {
    if (allowed && !allowed.has(a.id)) return false; // the TA left this one out
    const m = mine?.get(a.id);
    // no mark (absent / not entered) gets nothing; with best-of only counted ones
    return (
      !!m &&
      m.score !== null &&
      a.total > 0 &&
      a.weight > 0 &&
      (!applyBestOf || m.counted)
    );
  });
}

/** how many absolutes a student could still gain (every eligible mark at full) */
function roomFor(roll: string, items: CurveAssessment[], marks: CurveMarks) {
  const mine = marks.get(roll);
  return items.reduce(
    (sum, a) =>
      sum +
      ((a.total - (mine?.get(a.id)?.score ?? a.total)) / a.total) * a.weight,
    0,
  );
}

/**
 * Split `bonus` absolutes over the student's eligible assessments: each gets a
 * share of its room (more goes where more was lost), never past the max.
 * `locked` = marks the TA typed in by hand; they're kept and the rest re-balance.
 */
export function splitBonus(
  items: CurveAssessment[],
  originals: Map<string, number>,
  bonus: number,
  step: number,
  locked: Map<string, number> = new Map(),
): Map<string, number> {
  const out = new Map<string, number>();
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
  const roomOf = (a: CurveAssessment) =>
    ((a.total - (originals.get(a.id) ?? 0)) / a.total) * a.weight;
  const room = free.reduce((s, a) => s + roomOf(a), 0);
  const share = room > 0 ? Math.max(0, Math.min(1, left / room)) : 0;
  for (const a of free) {
    const orig = originals.get(a.id) ?? 0;
    // round the marks being ADDED (so an original like 7.25 is never changed by
    // rounding), never below the original or above the max
    const added = Math.max(0, round(share * (a.total - orig), step));
    out.set(a.id, clean(Math.min(a.total, orig + added)));
  }
  return out;
}

export function buildPlan(
  students: { roll: string; name: string }[],
  assessments: CurveAssessment[],
  marks: CurveMarks,
  possible: number,
  opts: CurveOptions,
): CurvePlan {
  const rows = students.map((s) => {
    const items = eligible(s.roll, assessments, marks, opts.applyBestOf, opts.allowed);
    return {
      ...s,
      items,
      current: totalFor(s.roll, assessments, marks, opts.applyBestOf),
      room: roomFor(s.roll, items, marks),
    };
  });
  const n = rows.length;
  const currentAvg = n ? rows.reduce((s, r) => s + r.current, 0) / n : 0;
  const targetAvg =
    (Math.max(0, Math.min(100, opts.targetPct)) / 100) * possible;

  // what a student ends with for a given strength p of the method (capped by their room)
  const newTotal = (r: (typeof rows)[number], p: number) => {
    const above = r.current >= targetAvg;
    if (above && !opts.includeAbove) return r.current;
    let want = r.current;
    if (opts.method === "fair") {
      // everyone it applies to gets the same share of the marks they're missing:
      // the lowest gain the most, gaps shrink but never close, so a student who
      // was ahead stays ahead (the order check below also covers rounding)
      want = r.current + p * (possible - r.current);
    } else if (opts.method === "flat") {
      want = r.current + p;
    } else {
      want = r.current * (1 + p);
    }
    return Math.min(r.current + r.room, Math.max(r.current, want));
  };
  const avgAt = (p: number) =>
    n ? rows.reduce((s, r) => s + newTotal(r, p), 0) / n : 0;
  const hi =
    opts.method === "fair" ? 1 : opts.method === "flat" ? possible : 50;

  // strength needed to reach an average of `aim` (before rounding)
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

  // rounding and the "nobody passes someone ahead" rule can land a bit short of
  // the target, so aim a little higher and try again (a few times at most)
  let aim = targetAvg;
  let best = build(solve(aim));
  for (
    let i = 0;
    i < 6 &&
    targetAvg > currentAvg &&
    best.avg < targetAvg - 1e-6 &&
    best.reachable;
    i++
  ) {
    aim += targetAvg - best.avg;
    const next = build(solve(aim));
    if (next.avg > best.avg + 1e-9) best = next;
    if (!next.reachable) break;
  }
  // honest flag: did the marks actually get within half a percent of the target?
  const reachable =
    targetAvg <= currentAvg + 1e-9 || best.avg >= targetAvg - 0.005 * possible;

  return {
    possible,
    currentAvg,
    targetAvg,
    reachable,
    students: best.students,
  };

  function build({ p, ok }: { p: number; ok: boolean }) {
    const results = rows.map((r) => {
      const planned = newTotal(r, p);
      const originals = new Map(
        r.items.map((a) => [a.id, marks.get(r.roll)?.get(a.id)?.score ?? 0]),
      );
      const split = splitBonus(
        r.items,
        originals,
        planned - r.current,
        opts.step,
      );
      return { r, planned, originals, split };
    });
    const totalOf = (roll: string, split: Map<string, number>) =>
      totalFor(roll, assessments, marks, opts.applyBestOf, split);

    if (opts.method === "fair") {
      // rounding marks to halves can nudge a student a little past someone who was
      // ahead of them. Keep the promise: going from the top, nobody ends above
      // anyone who started above them.
      const order = [...results].sort((x, y) => y.r.current - x.r.current);
      let ceiling = Infinity;
      for (let i = 0; i < order.length;) {
        let j = i;
        while (
          j < order.length &&
          Math.abs(order[j].r.current - order[i].r.current) < 1e-9
        )
          j++;
        const group = order.slice(i, j);
        for (const g of group) {
          if (totalOf(g.r.roll, g.split) <= ceiling + 1e-9) continue;
          let lo = 0;
          let top = g.planned - g.r.current;
          let best = splitBonus(g.r.items, g.originals, 0, opts.step);
          for (let k = 0; k < 40; k++) {
            const mid = (lo + top) / 2;
            const trial = splitBonus(g.r.items, g.originals, mid, opts.step);
            if (totalOf(g.r.roll, trial) <= ceiling + 1e-9) {
              lo = mid;
              best = trial;
            } else top = mid;
          }
          g.split = best;
          g.planned = totalOf(g.r.roll, best);
        }
        for (const g of group)
          ceiling = Math.min(ceiling, totalOf(g.r.roll, g.split));
        i = j;
      }
    }

    const out = results.map(({ r, planned, originals, split }) => ({
      roll: r.roll,
      name: r.name,
      current: r.current,
      planned,
      items: r.items.map((a) => ({
        id: a.id,
        original: originals.get(a.id) ?? 0,
        suggested: split.get(a.id) ?? originals.get(a.id) ?? 0,
      })),
    }));
    const avg = n
      ? results.reduce((s, g) => s + totalOf(g.r.roll, g.split), 0) / n
      : 0;
    return { students: out, avg, reachable: ok };
  }
}
