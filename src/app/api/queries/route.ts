export const runtime = "nodejs";

import { NextResponse } from "next/server";
import { after } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Database } from "@/types/database";
import { sendQueryEmail } from "@/lib/email/gmail";
import { formatStatus } from "@/lib/format";
import { startPush } from "@/lib/notifications/push";

import { createRateLimiter } from "@/lib/rate-limit";
import {
  ATTACHMENT_BUCKET,
  MAX_ATTACHMENTS,
  MAX_ATTACHMENT_BYTES,
  attachmentKind,
  pdfLooksActive,
  safeFileName,
  type AttachmentKind,
} from "@/lib/attachments";

const studentQueryRateLimit = createRateLimiter({ tokens: 5, window: "10 m" });

const createQuerySchema = z.object({
  enrollmentId: z.string().uuid("Invalid enrollment ID."),
  assessmentId: z.string().uuid("Invalid assessment ID.").nullable().optional(),
  title: z.string().trim().min(1, "Title is required.").max(150, "Title must be 150 characters or fewer."),
  description: z.string().trim().min(1, "Description is required.").max(3000, "Description must be 3000 characters or fewer."),
  priority: z.enum(["low", "medium", "high"]).optional(),
});

const updateQueryStatusSchema = z.object({
  action: z.literal("updateStatus"),
  queryId: z.string().uuid("Invalid query ID."),
  newStatus: z.enum(["pending", "in_review", "resolved", "rejected"]),
});

/**
 * GET /api/queries
 * Fetch queries. TA sees all, student sees only their own.
 */
export async function GET(request: Request) {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user)
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { data: profile } = await supabase
      .from("profiles")
      .select("role")
      .eq("id", user.id)
      .single();

    const url = new URL(request.url);
    const status = url.searchParams.get("status");

    let selectStr = `
        id,
        student_id,
        enrollment_id,
        assessment_id,
        title,
        description,
        priority,
        status,
        created_at,
        updated_at,
        profiles:student_id ( full_name, roll_number ),
        assessments:assessment_id ( title, section_course_id ),
        enrollments ( sections ( name ) ),
        query_attachments ( id )
    `;

    if (profile?.role === "ta") {
      selectStr = selectStr.replace(
        "enrollments ( sections ( name ) )",
        "enrollments!inner ( section_id, sections ( name ) )"
      );
    }

    let query = supabase
      .from("queries")
      .select(selectStr)
      .order("created_at", { ascending: false });

    // Students only see their own queries
    if (profile?.role === "student") {
      query = query.eq("student_id", user.id);
    } else if (profile?.role === "ta") {
      // Scope the TA's list to the active term, matching the behaviour the
      // TA dashboard already implements and the README documents. Without
      // this the queries page showed every query ever raised, so last
      // semester's resolved disputes stayed mixed in with this one's.
      const { data: activeTerm } = await supabase
        .from("terms")
        .select("id")
        .eq("is_active", true)
        .maybeSingle();

      if (activeTerm) {
        const { data: activeSections } = await supabase
          .from("sections")
          .select("id")
          .eq("term_id", activeTerm.id);

        const sectionIds = (activeSections || []).map((s) => s.id);

        if (sectionIds.length > 0) {
          query = query.in("enrollments.section_id", sectionIds);
        } else {
          // An empty term legitimately has no queries; an impossible filter
          // returns the empty list rather than silently falling back to all.
          query = query.in("id", ["00000000-0000-0000-0000-000000000000"]);
        }
      }
      // No active term at all -> leave unscoped so the TA can still triage.
    }

    if (status && status !== "all") {
      query = query.eq(
        "status",
        status as Database["public"]["Tables"]["queries"]["Row"]["status"]
      );
    }

    const { data, error } = await query;
    if (error) throw error;

    return NextResponse.json({ queries: data || [] });
  } catch (err: unknown) {
    console.error("Queries fetch error:", err);
    return NextResponse.json(
      { error: "An unexpected error occurred" },
      { status: 500 }
    );
  }
}

/**
 * POST /api/queries
 * Create a new query (student) or update status (TA).
 */
export async function POST(request: Request) {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user)
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { data: profile } = await supabase
      .from("profiles")
      .select("role")
      .eq("id", user.id)
      .single();

    // a student's new query comes as a form (so files can come along); everything else as JSON
    const isForm = (request.headers.get("content-type") || "").includes("multipart/form-data");
    let files: File[] = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let body: any;
    if (isForm) {
      if (Number(request.headers.get("content-length") || 0) > MAX_ATTACHMENT_BYTES + 256 * 1024) {
        return NextResponse.json({ error: "The files are too large. Together they must be under 4 MB." }, { status: 413 });
      }
      let form: FormData;
      try {
        form = await request.formData();
      } catch {
        return NextResponse.json({ error: "Couldn't read your query. Please try again." }, { status: 400 });
      }
      const field = (k: string) => {
        const v = form.get(k);
        return typeof v === "string" ? v : undefined;
      };
      body = {
        enrollmentId: field("enrollmentId"),
        assessmentId: field("assessmentId") || null,
        title: field("title"),
        description: field("description"),
        priority: field("priority") || undefined,
      };
      files = form
        .getAll("attachments")
        .filter((f): f is File => typeof f === "object" && f !== null && "arrayBuffer" in f && f.size > 0);
    } else {
      body = await request.json().catch(() => null);
      if (!body || typeof body !== "object") return NextResponse.json({ error: "Invalid request" }, { status: 400 });
    }

    // TA updating status
    if (body.action === "updateStatus" && profile?.role === "ta") {
      const parsed = updateQueryStatusSchema.safeParse(body);
      if (!parsed.success) {
        return NextResponse.json(
          { error: parsed.error.issues[0]?.message || "Invalid query or status." },
          { status: 400 }
        );
      }
      const { queryId, newStatus } = parsed.data;

      const { error } = await supabase
        .from("queries")
        .update({ status: newStatus })
        .eq("id", queryId);

      if (error) throw error;

      // Create notification for the student
      const { data: rawQueryData } = await supabase
        .from("queries")
        .select(`
          student_id, 
          title,
          profiles:student_id ( email, full_name )
        `)
        .eq("id", queryId)
        .single();
        
      type QueryData = Pick<import("@/types/database").Database["public"]["Tables"]["queries"]["Row"], "student_id" | "title"> & {
        profiles: Pick<import("@/types/database").Database["public"]["Tables"]["profiles"]["Row"], "email" | "full_name"> | null;
      };
      
      const queryData = rawQueryData as unknown as QueryData | null;

      if (queryData) {
        // Create notification for the student
        let pushed: Promise<Set<string>> = Promise.resolve(new Set());
        try {
          const notice = {
            recipient_id: queryData.student_id,
            type: "query_update",
            title: `Query "${queryData.title}" → ${formatStatus(newStatus)}`,
            body: `Your query has been marked as ${formatStatus(newStatus)} by the TA.`,
            related_id: queryId,
          };
          await supabase.from("notifications").insert(notice);
          pushed = startPush(createAdminClient(), [notice]);
          after(() => pushed);
        } catch (notifErr) {
          console.error("Failed to insert notification:", notifErr);
        }

        // Send email via Gmail SMTP without blocking
        const studentEmail = queryData.profiles?.email;
        if (studentEmail) {
          after(async () => {
            // got it as a phone notification: no email needed
            if ((await pushed).has(queryData.student_id)) return;
            await Promise.allSettled([
              sendQueryEmail({
                to: studentEmail,
                studentName: queryData.profiles?.full_name || "Student",
                queryTitle: queryData.title,
                kind: "status_change",
                message: `Status changed to ${formatStatus(newStatus)}`,
                queryId,
                recipientRole: "student",
              }).catch((err) => console.error("SMTP error (status change):", err)),
            ]);
          });
        }
      }

      return NextResponse.json({ success: true });
    }

    // Student creating query
    if (profile?.role === "student") {
      if (studentQueryRateLimit) {
        const { success, reset } = await studentQueryRateLimit.limit(`query-create:${user.id}`);
        if (!success) {
          const retryAfter = Math.ceil((reset - Date.now()) / 1000);
          return NextResponse.json(
            { error: "You're doing that too often. Please wait a few minutes and try again." },
            {
              status: 429,
              headers: { "Retry-After": retryAfter.toString() },
            }
          );
        }
      }

      const parsed = createQuerySchema.safeParse(body);
      if (!parsed.success) {
        return NextResponse.json(
          { error: parsed.error.issues[0]?.message || "Please provide valid query details." },
          { status: 400 }
        );
      }
      const { enrollmentId, assessmentId, title, description, priority } = parsed.data;

      // attachments: a few photos or PDFs, checked by what they really are
      if (files.length > MAX_ATTACHMENTS) {
        return NextResponse.json({ error: `You can attach up to ${MAX_ATTACHMENTS} files.` }, { status: 400 });
      }
      if (files.reduce((s, f) => s + f.size, 0) > MAX_ATTACHMENT_BYTES) {
        return NextResponse.json({ error: "The files are too large. Together they must be under 4 MB." }, { status: 413 });
      }
      const uploads: { content: Buffer; kind: AttachmentKind; name: string }[] = [];
      for (const f of files) {
        const content = Buffer.from(await f.arrayBuffer());
        const kind = attachmentKind(content);
        if (!kind) {
          return NextResponse.json({ error: `"${safeFileName(f.name, "")}" isn't a photo or PDF. Only JPG, PNG, WebP and PDF files can be attached.` }, { status: 400 });
        }
        if (kind.type === "application/pdf" && pdfLooksActive(content)) {
          return NextResponse.json({ error: "That PDF has scripts or files inside it, so it can't be attached. Save it again as a plain PDF, or attach a photo instead." }, { status: 400 });
        }
        uploads.push({ content, kind, name: safeFileName(f.name, kind.ext) });
      }

      // Confirm the enrollment belongs to the student filing the query.
      // Without this the enrollment ID is simply whatever the browser sent,
      // so a student could file a dispute against a classmate's enrollment
      // and pull that classmate into their notification thread.
      const { data: ownEnrollment } = await supabase
        .from("enrollments")
        .select("id")
        .eq("id", enrollmentId)
        .eq("student_id", user.id)
        .maybeSingle();

      if (!ownEnrollment) {
        return NextResponse.json(
          { error: "You are not enrolled in that course" },
          { status: 403 }
        );
      }

      const { data, error } = await supabase.from("queries").insert({
        student_id: user.id,
        enrollment_id: enrollmentId,
        assessment_id: assessmentId || null,
        title,
        description,
        priority: priority || "medium",
        status: "pending",
      }).select("id").single();

      if (error) throw error;

      // files go in a private bucket under the student's own folder; if any step
      // fails, everything is undone so the student can simply send it again
      if (uploads.length > 0) {
        const admin = createAdminClient();
        const paths: string[] = [];
        const undo = async () => {
          if (paths.length) await admin.storage.from(ATTACHMENT_BUCKET).remove(paths).catch(() => {});
          await admin.from("queries").delete().eq("id", data.id);
        };
        for (const [i, u] of uploads.entries()) {
          const path = `${user.id}/${data.id}/${i + 1}.${u.kind.ext}`;
          const { error: upErr } = await admin.storage
            .from(ATTACHMENT_BUCKET)
            .upload(path, u.content, { contentType: u.kind.type, upsert: false });
          if (upErr) {
            console.error("query attachment upload failed:", upErr.message);
            await undo();
            return NextResponse.json(
              { error: "Couldn't upload your files, so the query wasn't sent. Please try again, or send it without files." },
              { status: 500 }
            );
          }
          paths.push(path);
        }
        const { error: rowErr } = await admin.from("query_attachments").insert(
          uploads.map((u, i) => ({
            query_id: data.id,
            file_url: paths[i],
            file_name: u.name,
            mime_type: u.kind.type,
            size_bytes: u.content.length,
          }))
        );
        if (rowErr) {
          console.error("query attachment rows failed:", rowErr.code, rowErr.message);
          await undo();
          return NextResponse.json(
            { error: `Couldn't save your files (code ${rowErr.code}), so the query wasn't sent. Please try again, or send it without files.` },
            { status: 500 }
          );
        }
      }

      // Notify the TA — find TA users
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data: tas } = await (supabase as any).rpc("get_ta_contacts");

      if (tas && tas.length > 0) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const notifications = tas.map((ta: any) => ({
          recipient_id: ta.id,
          type: "new_query",
          title: `New query: "${title}"`,
          body: `A student raised a ${priority || "medium"} priority query${uploads.length ? ` with ${uploads.length} attachment${uploads.length === 1 ? "" : "s"}` : ""}.`,
          related_id: data.id,
        }));
        await supabase.from("notifications").insert(notifications);
        const pushed = startPush(createAdminClient(), notifications);

        // Send emails (not to TAs who got it as a phone notification)
        after(async () => {
          const reached = await pushed;
          const emailPromises = tas
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            .filter((ta: any) => ta.email && !reached.has(ta.id))
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            .map((ta: any) =>
              sendQueryEmail({
                to: ta.email,
                studentName: "TA",
                queryTitle: title,
                kind: "new_query",
                message: `Priority: ${priority || "medium"}${uploads.length ? `\nAttachments: ${uploads.length} (open the query in TAMS to see them)` : ""}\n\n${description}`,
                queryId: data.id,
                recipientRole: "ta",
              }).catch((err) =>
                console.error(`Failed to send new query email to ${ta.email}:`, err)
              )
            );
          await Promise.allSettled(emailPromises);
        });
      } else {
        console.warn("No TAs found to notify for new query");
      }

      return NextResponse.json({ success: true });
    }

    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  } catch (err: unknown) {
    console.error("Queries error:", err);
    return NextResponse.json(
      { error: "An unexpected error occurred" },
      { status: 500 }
    );
  }
}

/**
 * DELETE /api/queries?id=<queryId>
 * TA can delete a query.
 */
export async function DELETE(request: Request) {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { data: profile } = await supabase
      .from("profiles")
      .select("role")
      .eq("id", user.id)
      .single();

    if (profile?.role !== "ta") {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const url = new URL(request.url);
    const id = url.searchParams.get("id");
    const parsed = z.string().uuid("A valid query ID is required.").safeParse(id);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "A valid query ID is required." },
        { status: 400 }
      );
    }
    const queryId = parsed.data;

    // delete notifications where related_id = id
    try {
      const admin = createAdminClient();
      await admin.from("notifications").delete().eq("related_id", queryId);
    } catch (notifErr) {
      console.error("Failed to delete notifications with admin client:", notifErr);
      await supabase.from("notifications").delete().eq("related_id", queryId);
    }

    // its files, removed from storage once the query is gone
    const { data: files } = await createAdminClient().from("query_attachments").select("file_url").eq("query_id", queryId);

    // then delete the query (replies and attachment rows are removed automatically)
    const { error: queryDeleteError } = await supabase
      .from("queries")
      .delete()
      .eq("id", queryId);

    if (queryDeleteError) {
      console.error("Query delete error:", queryDeleteError);
      return NextResponse.json(
        { error: "Couldn't delete the query. Please try again." },
        { status: 500 }
      );
    }

    const paths = (files || []).map((f) => f.file_url).filter((p) => p.endsWith(`/${queryId}/${p.split("/").pop()}`));
    if (paths.length) {
      await createAdminClient().storage.from(ATTACHMENT_BUCKET).remove(paths).catch((e) => console.error("attachment cleanup failed:", e));
    }

    return NextResponse.json({ success: true });
  } catch (err: unknown) {
    console.error("Query delete error:", err);
    return NextResponse.json(
      { error: "Couldn't delete the query. Please try again." },
      { status: 500 }
    );
  }
}
