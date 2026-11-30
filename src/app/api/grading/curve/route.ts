export const runtime = "nodejs";

import { NextResponse, after } from "next/server";
import { z } from "zod";
import { createClient as createPlainClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { createRateLimiter } from "@/lib/rate-limit";
import { notifyMarksUpdated } from "@/lib/marks-notify";

// password tries for this action: 5 per 10 minutes per TA (when rate limiting is set up)
const passwordLimit = createRateLimiter({ tokens: 5, window: "10 m" });

const schema = z.object({
  scId: z.string().uuid(),
  password: z.string().min(1, "Enter your password.").max(200),
  changes: z
    .array(
      z.object({
        roll: z.string().min(1).max(40),
        assessmentId: z.string().uuid(),
        from: z.number().finite().nullable(),
        to: z.number().finite().min(0),
      })
    )
    .min(1, "There are no marks to update.")
    .max(5000, "That's too many marks for one update."),
});

// mid and final are never changed from here (they're hidden from TAs in Analytics)
const ALLOWED_TYPES = new Set(["assignment", "quiz", "cp", "project"]);
const same = (a: number | null, b: number | null) =>
  a === null || b === null ? a === b : Math.abs(a - b) < 1e-6;

/**
 * POST /api/grading/curve — saves the marks from the curve planner.
 * Needs the TA's password again. Refuses if any mark changed since the plan
 * was made (another save, a sync, another tab), so nothing is overwritten.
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
    // end only that check's session
    await checker.auth.signOut({ scope: "local" }).catch(() => {});

    // ── 2) everything in the plan must belong to this class
    const { data: sc } = await supabase
      .from("section_courses")
      .select("id, section_id, course_id")
      .eq("id", scId)
      .maybeSingle();
    if (!sc) return NextResponse.json({ error: "That class wasn't found. Reload the page." }, { status: 404 });

    const { data: assessments } = await supabase
      .from("assessments")
      .select("id, type, max_marks")
      .eq("section_course_id", scId);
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

    const rows: { enrollment_id: string; assessment_id: string; score: number; from: number | null }[] = [];
    const seen = new Set<string>();
    for (const c of changes) {
      const a = assessmentById.get(c.assessmentId);
      const enrollmentId = enrollmentByRoll.get(c.roll.toLowerCase());
      if (!a || !ALLOWED_TYPES.has(a.type)) {
        return NextResponse.json({ error: "An assessment in the plan no longer exists in this class. Reload the page.", code: "stale" }, { status: 409 });
      }
      if (!enrollmentId) {
        return NextResponse.json({ error: `${c.roll} is no longer an active student in this class. Reload the page.`, code: "stale" }, { status: 409 });
      }
      const max = Number(a.max_marks);
      if (c.to > max + 1e-9) return NextResponse.json({ error: `A new mark is above the maximum of ${max}.` }, { status: 400 });
      if (c.from !== null && c.to < c.from - 1e-9) return NextResponse.json({ error: "The planner can only add marks, not remove them." }, { status: 400 });
      const key = `${enrollmentId}:${c.assessmentId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({ enrollment_id: enrollmentId, assessment_id: c.assessmentId, score: Math.round(c.to * 10000) / 10000, from: c.from });
    }

    // ── 3) nothing may have changed since the plan was made
    const { data: current } = await supabase
      .from("marks")
      .select("enrollment_id, assessment_id, score")
      .in("enrollment_id", [...new Set(rows.map((r) => r.enrollment_id))])
      .in("assessment_id", [...new Set(rows.map((r) => r.assessment_id))]);
    const now = new Map((current || []).map((m) => [`${m.enrollment_id}:${m.assessment_id}`, m.score === null ? null : Number(m.score)]));
    const changedMeanwhile = rows.filter((r) => !same(now.get(`${r.enrollment_id}:${r.assessment_id}`) ?? null, r.from));
    if (changedMeanwhile.length > 0) {
      return NextResponse.json(
        {
          error: `${changedMeanwhile.length} mark${changedMeanwhile.length === 1 ? " was" : "s were"} changed since you made this plan (by a save, a sync or another tab). Nothing was updated. Reload the page and plan again.`,
          code: "stale",
        },
        { status: 409 }
      );
    }

    // ── 4) one upsert: all marks are saved, or none are
    const { error: upsertError } = await supabase.from("marks").upsert(
      rows.map((r) => ({ enrollment_id: r.enrollment_id, assessment_id: r.assessment_id, score: r.score, updated_by: user.id })),
      { onConflict: "enrollment_id,assessment_id" }
    );
    if (upsertError) {
      console.error("curve upsert failed:", upsertError.code, upsertError.message);
      return NextResponse.json({ error: `Couldn't update the marks (code ${upsertError.code}). Nothing was changed.` }, { status: 500 });
    }

    const notify = rows.filter((r) => !same(r.from, r.score)).map((r) => ({ enrollmentId: r.enrollment_id, assessmentId: r.assessment_id }));
    if (notify.length > 0) {
      after(() => notifyMarksUpdated(createAdminClient(), notify).catch((err) => console.error("marks notice failed:", err)));
    }

    return NextResponse.json({
      success: true,
      updated: rows.length,
      students: new Set(rows.map((r) => r.enrollment_id)).size,
    });
  } catch (err) {
    console.error("curve error:", err);
    return NextResponse.json({ error: "Something went wrong. Nothing was changed." }, { status: 500 });
  }
}
