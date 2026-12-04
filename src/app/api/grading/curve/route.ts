export const runtime = "nodejs";

import { NextResponse, after } from "next/server";
import { z } from "zod";
import { createClient as createPlainClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { createRateLimiter } from "@/lib/rate-limit";
import { notifyMarksUpdated } from "@/lib/notifications/marks-notify";

// password tries for this action: 5 per 10 minutes per TA (when rate limiting is set up)
const passwordLimit = createRateLimiter({ tokens: 5, window: "10 m" });

const MAX_NEW = 10;

// what the plan was based on, to catch changes made since
const snapshotSchema = z.object({
  assessmentIds: z.array(z.string().uuid()).max(500),
  marks: z
    .array(z.object({ roll: z.string().min(1).max(40), assessmentId: z.string().uuid(), score: z.number().finite() }))
    .max(50000),
});

const schema = z
  .object({
    scId: z.string().uuid(),
    password: z.string().min(1, "Enter your password.").max(200),
    // extra marks on existing assessments
    changes: z
      .array(
        z.object({
          roll: z.string().min(1).max(40),
          assessmentId: z.string().uuid(),
          from: z.number().finite().nullable(),
          to: z.number().finite().min(0),
        })
      )
      .max(5000, "That's too many marks for one update."),
    // new assessments from the plan (all of one type), each with a mark for every student
    newAssessments: z
      .object({
        type: z.enum(["quiz", "assignment", "cp"]),
        items: z
          .array(
            z.object({
              title: z.string().trim().min(1, "Give the new assessment a title.").max(100, "The title must be 100 characters or fewer."),
              maxMarks: z.number().finite().gt(0).max(1000),
              weight: z.number().finite().min(0).max(100),
              marks: z
                .array(z.object({ roll: z.string().min(1).max(40), score: z.number().finite().min(0) }))
                .min(1)
                .max(2000),
            })
          )
          .min(1)
          .max(MAX_NEW, `You can add up to ${MAX_NEW} new assessments at once.`),
        snapshot: snapshotSchema,
      })
      .nullable()
      .optional(),
    // older pages send one new assessment like this: still accepted, so nothing is lost
    newAssessment: z
      .object({
        type: z.enum(["quiz", "assignment", "cp"]),
        title: z.string().trim().min(1).max(100),
        maxMarks: z.number().finite().gt(0).max(1000),
        weight: z.number().finite().min(0).max(100),
        marks: z.array(z.object({ roll: z.string().min(1).max(40), score: z.number().finite().min(0) })).min(1).max(2000),
        snapshot: snapshotSchema,
      })
      .nullable()
      .optional(),
  })
  .refine((d) => d.changes.length > 0 || !!d.newAssessments || !!d.newAssessment, { message: "There are no marks to update." });

// mid and final are never changed from here (they're hidden from TAs in Analytics)
const ALLOWED_TYPES = new Set(["assignment", "quiz", "cp", "project"]);
const same = (a: number | null, b: number | null) => (a === null || b === null ? a === b : Math.abs(a - b) < 1e-6);
const stale = (error: string) => NextResponse.json({ error, code: "stale" }, { status: 409 });

/**
 * POST /api/grading/curve — saves the curve planner: extra marks on existing
 * assessments and/or a new assessment with its marks. Needs the TA's password
 * again. Refuses if anything changed since the plan was made, so nothing is
 * overwritten. All marks are saved together, or none are.
 */
export async function POST(request: Request) {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user?.email) return NextResponse.json({ error: "Your session has ended. Please sign in again." }, { status: 401 });

    const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).single();
    if (profile?.role !== "ta") return NextResponse.json({ error: "Only TAs can update marks." }, { status: 403 });

    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0]?.message || "Invalid request." }, { status: 400 });
    }
    const { scId, password, changes } = parsed.data;
    const legacy = parsed.data.newAssessment;
    const newSet = parsed.data.newAssessments
      ? parsed.data.newAssessments
      : legacy
        ? { type: legacy.type, snapshot: legacy.snapshot, items: [{ title: legacy.title, maxMarks: legacy.maxMarks, weight: legacy.weight, marks: legacy.marks }] }
        : null;

    if (passwordLimit) {
      const { success } = await passwordLimit.limit(`curve-password:${user.id}`);
      if (!success) {
        return NextResponse.json(
          { error: "Too many password attempts. Please wait 10 minutes and try again.", code: "locked" },
          { status: 429 }
        );
      }
    }

    // ── 1) password check, on a separate client so the current login isn't touched
    const checker = createPlainClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    const { data: signIn, error: signInError } = await checker.auth.signInWithPassword({ email: user.email, password });
    if (signInError || !signIn.user || signIn.user.id !== user.id) {
      const tooMany = signInError?.status === 429;
      return NextResponse.json(
        tooMany
          ? { error: "Too many password attempts. Please wait a few minutes and try again.", code: "locked" }
          : { error: "That password is wrong.", code: "wrong_password" },
        { status: tooMany ? 429 : 401 }
      );
    }
    await checker.auth.signOut({ scope: "local" }).catch(() => {}); // end only that check's session

    // ── 2) everything must belong to this class
    const { data: sc } = await supabase.from("section_courses").select("id, section_id, course_id").eq("id", scId).maybeSingle();
    if (!sc) return NextResponse.json({ error: "That class wasn't found. Reload the page." }, { status: 404 });

    const { data: assessments } = await supabase.from("assessments").select("id, type, max_marks, title").eq("section_course_id", scId);
    const assessmentById = new Map((assessments || []).map((a) => [a.id, a]));

    const { data: enrollments } = await supabase
      .from("enrollments")
      .select("id, profiles:student_id ( roll_number )")
      .eq("section_id", sc.section_id)
      .eq("course_id", sc.course_id)
      .eq("status", "active");
    const enrollmentByRoll = new Map<string, string>();
    for (const e of (enrollments || []) as unknown as { id: string; profiles: { roll_number: string | null } | null }[]) {
      if (e.profiles?.roll_number) enrollmentByRoll.set(e.profiles.roll_number.toLowerCase(), e.id);
    }

    // extra marks on existing assessments
    const rows: { enrollment_id: string; assessment_id: string; score: number; from: number | null }[] = [];
    const seen = new Set<string>();
    for (const c of changes) {
      const a = assessmentById.get(c.assessmentId);
      const enrollmentId = enrollmentByRoll.get(c.roll.toLowerCase());
      if (!a || !ALLOWED_TYPES.has(a.type)) return stale("An assessment in the plan no longer exists in this class. Reload the page.");
      if (!enrollmentId) return stale(`${c.roll} is no longer an active student in this class. Reload the page.`);
      const max = Number(a.max_marks);
      if (c.to > max + 1e-9) return NextResponse.json({ error: `A new mark is above the maximum of ${max}.` }, { status: 400 });
      if (c.from !== null && c.to < c.from - 1e-9) {
        return NextResponse.json({ error: "The planner can only add marks, not remove them." }, { status: 400 });
      }
      const key = `${enrollmentId}:${c.assessmentId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({ enrollment_id: enrollmentId, assessment_id: c.assessmentId, score: Math.round(c.to * 10000) / 10000, from: c.from });
    }

    // new assessments: titles free (and different from each other), and the same
    // assessments/marks of their type as when planned
    const newRows: { item: number; enrollment_id: string; score: number }[] = [];
    if (newSet) {
      const { type, snapshot } = newSet;
      const taken = new Set((assessments || []).map((a) => a.title.trim().toLowerCase()));
      for (const it of newSet.items) {
        const t = it.title.trim().toLowerCase();
        if (taken.has(t)) {
          return NextResponse.json({ error: `This class already has an assessment called "${it.title.trim()}". Pick another title.` }, { status: 409 });
        }
        taken.add(t); // two new ones can't share a title either
      }
      const nowIds = (assessments || []).filter((a) => a.type === type).map((a) => a.id).sort();
      const thenIds = [...snapshot.assessmentIds].sort();
      if (nowIds.length !== thenIds.length || nowIds.some((id, i) => id !== thenIds[i])) {
        return stale("Assessments in this class changed since you made this plan. Nothing was saved. Reload the page and plan again.");
      }
      const ids = [...enrollmentByRoll.values()];
      const current = new Map<string, number>();
      if (nowIds.length > 0 && ids.length > 0) {
        const { data: now } = await supabase
          .from("marks")
          .select("enrollment_id, assessment_id, score")
          .in("assessment_id", nowIds)
          .in("enrollment_id", ids)
          .not("score", "is", null);
        for (const m of now || []) current.set(`${m.enrollment_id}:${m.assessment_id}`, Number(m.score));
      }
      const then = new Map<string, number>();
      for (const m of snapshot.marks) {
        const e = enrollmentByRoll.get(m.roll.toLowerCase());
        if (e) then.set(`${e}:${m.assessmentId}`, m.score);
      }
      if (current.size !== then.size || [...current].some(([k, v]) => !then.has(k) || !same(then.get(k) as number, v))) {
        return stale("Some marks changed since you made this plan (by a save, a sync or another tab). Nothing was saved. Reload the page and plan again.");
      }
      for (const [item, it] of newSet.items.entries()) {
        const seenNew = new Set<string>();
        for (const m of it.marks) {
          const e = enrollmentByRoll.get(m.roll.toLowerCase());
          if (!e) return stale(`${m.roll} is no longer an active student in this class. Reload the page.`);
          if (m.score > it.maxMarks + 1e-9) return NextResponse.json({ error: `A mark is above the maximum of ${it.maxMarks}.` }, { status: 400 });
          if (seenNew.has(e)) continue;
          seenNew.add(e);
          newRows.push({ item, enrollment_id: e, score: Math.round(m.score * 10000) / 10000 });
        }
      }
    }

    // ── 3) the marks being raised must not have changed since the plan was made
    if (rows.length > 0) {
      const { data: current } = await supabase
        .from("marks")
        .select("enrollment_id, assessment_id, score")
        .in("enrollment_id", [...new Set(rows.map((r) => r.enrollment_id))])
        .in("assessment_id", [...new Set(rows.map((r) => r.assessment_id))]);
      const now = new Map((current || []).map((m) => [`${m.enrollment_id}:${m.assessment_id}`, m.score === null ? null : Number(m.score)]));
      const changedMeanwhile = rows.filter((r) => !same(now.get(`${r.enrollment_id}:${r.assessment_id}`) ?? null, r.from));
      if (changedMeanwhile.length > 0) {
        return stale(
          `${changedMeanwhile.length} mark${changedMeanwhile.length === 1 ? " was" : "s were"} changed since you made this plan (by a save, a sync or another tab). Nothing was updated. Reload the page and plan again.`
        );
      }
    }

    // ── 4) create the new assessments in one insert (classes that share a total weight re-split it automatically)
    const createdIds: string[] = [];
    if (newSet) {
      const { data: created, error: createError } = await supabase
        .from("assessments")
        .insert(
          newSet.items.map((it) => ({
            section_course_id: scId,
            type: newSet.type,
            title: it.title.trim(),
            max_marks: it.maxMarks,
            weight: it.weight,
          }))
        )
        .select("id, title");
      if (createError || !created || created.length !== newSet.items.length) {
        console.error("curve: create assessments failed:", createError?.code, createError?.message);
        if (created?.length) await supabase.from("assessments").delete().in("id", created.map((c) => c.id));
        const duplicate = createError?.code === "23505";
        return NextResponse.json(
          {
            error: duplicate
              ? "One of the new assessment titles is already used in this class. Pick another title."
              : `Couldn't create the new assessments (code ${createError?.code ?? "unknown"}). Nothing was saved.`,
          },
          { status: duplicate ? 409 : 500 }
        );
      }
      // match by title (the order a database returns rows in isn't guaranteed)
      const idByTitle = new Map(created.map((c) => [c.title.trim().toLowerCase(), c.id]));
      for (const it of newSet.items) createdIds.push(idByTitle.get(it.title.trim().toLowerCase()) as string);
    }

    // ── 5) one upsert for everything: all marks are saved, or none are
    const all = [
      ...rows.map((r) => ({ enrollment_id: r.enrollment_id, assessment_id: r.assessment_id, score: r.score, updated_by: user.id })),
      ...newRows.map((r) => ({ enrollment_id: r.enrollment_id, assessment_id: createdIds[r.item], score: r.score, updated_by: user.id })),
    ];
    const { error: upsertError } = await supabase.from("marks").upsert(all, { onConflict: "enrollment_id,assessment_id" });
    if (upsertError) {
      if (createdIds.length) await supabase.from("assessments").delete().in("id", createdIds); // don't leave it half done
      console.error("curve upsert failed:", upsertError.code, upsertError.message);
      return NextResponse.json({ error: `Couldn't save the marks (code ${upsertError.code}). Nothing was changed.` }, { status: 500 });
    }

    const notify = [
      ...rows.filter((r) => !same(r.from, r.score)).map((r) => ({ enrollmentId: r.enrollment_id, assessmentId: r.assessment_id })),
      ...newRows.map((r) => ({ enrollmentId: r.enrollment_id, assessmentId: createdIds[r.item] })),
    ];
    if (notify.length > 0) {
      after(() => notifyMarksUpdated(createAdminClient(), notify).catch((err) => console.error("marks notice failed:", err)));
    }

    return NextResponse.json({
      success: true,
      created: createdIds.length,
      updated: rows.length,
      newMarks: newRows.length,
      students: new Set([...rows, ...newRows].map((r) => r.enrollment_id)).size,
    });
  } catch (err) {
    console.error("curve error:", err);
    return NextResponse.json({ error: "Something went wrong. Nothing was changed." }, { status: 500 });
  }
}
