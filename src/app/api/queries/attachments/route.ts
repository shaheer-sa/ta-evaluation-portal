export const runtime = "nodejs";

import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { ATTACHMENT_BUCKET } from "@/lib/attachments";

// links work for 15 minutes; opening the query again gives new ones
const LINK_SECONDS = 15 * 60;

/**
 * GET /api/queries/attachments?queryId=<id> — the files on a query, as
 * short-lived links. Only the student who raised it and TAs can see them.
 */
export async function GET(request: Request) {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return NextResponse.json({ error: "Please sign in again." }, { status: 401 });

    const parsed = z.string().uuid().safeParse(new URL(request.url).searchParams.get("queryId"));
    if (!parsed.success) return NextResponse.json({ error: "Invalid query." }, { status: 400 });
    const queryId = parsed.data;

    // read through the user's own access rules: a student only finds their own queries
    const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).single();
    const { data: query } = await supabase.from("queries").select("id, student_id").eq("id", queryId).maybeSingle();
    if (!query || (profile?.role !== "ta" && query.student_id !== user.id)) {
      return NextResponse.json({ error: "That query wasn't found." }, { status: 404 });
    }

    const admin = createAdminClient();
    const { data: rows, error } = await admin
      .from("query_attachments")
      .select("id, file_name, file_url, mime_type, size_bytes, created_at")
      .eq("query_id", queryId)
      .order("created_at", { ascending: true });
    if (error) {
      console.error("attachments read failed:", error.code, error.message);
      return NextResponse.json({ error: "Couldn't load the files. Please try again." }, { status: 500 });
    }

    // only files the server stored for this query, in this student's folder
    const folder = `${query.student_id}/${query.id}/`;
    const files = (rows || []).filter((r) => r.file_url.startsWith(folder) && !r.file_url.includes(".."));
    if (files.length === 0) return NextResponse.json({ attachments: [] });

    const { data: links, error: signError } = await admin.storage
      .from(ATTACHMENT_BUCKET)
      .createSignedUrls(
        files.map((f) => f.file_url),
        LINK_SECONDS
      );
    if (signError) {
      console.error("attachment links failed:", signError.message);
      return NextResponse.json({ error: "Couldn't load the files. Please try again." }, { status: 500 });
    }
    const urlByPath = new Map((links || []).map((l) => [l.path, l.signedUrl]));

    return NextResponse.json(
      {
        attachments: files
          .map((f) => ({
            id: f.id,
            name: f.file_name || "attachment",
            type: f.mime_type || "",
            size: f.size_bytes,
            url: urlByPath.get(f.file_url) || null,
          }))
          .filter((f) => f.url),
      },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (err) {
    console.error("attachments error:", err);
    return NextResponse.json({ error: "Couldn't load the files. Please try again." }, { status: 500 });
  }
}
