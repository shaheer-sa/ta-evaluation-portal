"use client";

import { useState, useTransition, useEffect, useRef } from "react";
import { useRouter, usePathname, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { fetchJson } from "@/lib/fetch-json";
import { Loader2, Plus, MessageSquare, Paperclip } from "lucide-react";
import { QueryThread } from "@/components/queries/query-thread";
import { AttachmentPicker, type PickedFile } from "@/components/queries/attachment-picker";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { formatStatus } from "@/lib/format";
import type { Database } from "@/types/database";

const STATUS_COLORS: Record<string, string> = {
  pending: "bg-yellow-500/10 text-yellow-600 border-yellow-500/30",
  in_review: "bg-blue-500/10 text-blue-600 border-blue-500/30",
  resolved: "bg-green-500/10 text-green-600 border-green-500/30",
  rejected: "bg-red-500/10 text-red-600 border-red-500/30",
};

export type QueryItem = Pick<Database["public"]["Tables"]["queries"]["Row"], "id" | "title" | "description" | "priority" | "status" | "created_at"> & {
  assessments: Pick<Database["public"]["Tables"]["assessments"]["Row"], "title"> | null;
  enrollments?: { sections: { name: string } | null } | null;
  query_attachments?: { id: string }[] | null;
};

export type EnrollmentRow = Pick<Database["public"]["Tables"]["enrollments"]["Row"], "id" | "section_id" | "course_id"> & {
  courses: Pick<Database["public"]["Tables"]["courses"]["Row"], "code" | "name"> | null;
  sections: Pick<Database["public"]["Tables"]["sections"]["Row"], "name"> | null;
};

export type AssessmentRow = Pick<Database["public"]["Tables"]["assessments"]["Row"], "id" | "title" | "type">;

interface ClientProps {
  initialQueries: QueryItem[];
  enrollments: EnrollmentRow[];
  assessments: AssessmentRow[];
  selectedEnrollment: string;
  openQueryId?: string;
}

export default function StudentQueriesClient({
  initialQueries,
  enrollments,
  assessments,
  selectedEnrollment,
  openQueryId,
}: ClientProps) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const openId = searchParams.get("open") || openQueryId;
  const handledOpenRef = useRef<string | null>(null);
  const [isPending, startTransition] = useTransition();
  
  const [showForm, setShowForm] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [highlightId, setHighlightId] = useState<string | null>(null);

  useEffect(() => {
    // param gone (we clear it after handling): forget it so the same query can be opened again
    if (!openId) {
      handledOpenRef.current = null;
      return;
    }
    if (handledOpenRef.current === openId) return;

    const found = initialQueries.some((q) => q.id === openId);
    if (found) {
      handledOpenRef.current = openId;
      setExpandedId(openId);
      setHighlightId(openId);
      router.replace(pathname, { scroll: false });
    } else {
      handledOpenRef.current = openId;
      toast.info("That query isn't in the current list. It may belong to an old term or was deleted.");
      router.replace(pathname, { scroll: false });
    }
  }, [openId, initialQueries, router, pathname]);

  useEffect(() => {
    if (!highlightId) return;

    const scrollTimer = setTimeout(() => {
      const el = document.getElementById(`query-${highlightId}`);
      el?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 200);

    const clearTimer = setTimeout(() => {
      setHighlightId(null);
    }, 3000);

    return () => {
      clearTimeout(scrollTimer);
      clearTimeout(clearTimer);
    };
  }, [highlightId]);

  const [formTitle, setFormTitle] = useState("");
  const [formDescription, setFormDescription] = useState("");
  const [formPriority, setFormPriority] = useState("medium");
  const [selectedAssessment, setSelectedAssessment] = useState("");
  const [attachments, setAttachments] = useState<PickedFile[]>([]);
  const [preparing, setPreparing] = useState(false);
  const submittingRef = useRef(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    // one query per press, even on a double click or a double Enter
    if (submittingRef.current || preparing) return;
    submittingRef.current = true;
    setIsSubmitting(true);
    try {
      // sent as a form so the files can come along
      const form = new FormData();
      form.set("enrollmentId", selectedEnrollment);
      form.set("assessmentId", selectedAssessment || "");
      form.set("title", formTitle);
      form.set("description", formDescription);
      form.set("priority", formPriority);
      for (const a of attachments) form.append("attachments", a.file, a.file.name);
      await fetchJson("/api/queries", { method: "POST", body: form });
      toast.success(attachments.length ? `Query sent with ${attachments.length} file${attachments.length === 1 ? "" : "s"}.` : "Query sent.", { id: "query-submit" });
      setShowForm(false);
      setFormTitle("");
      setFormDescription("");
      setFormPriority("medium");
      setAttachments([]);
      
      // Update the URL to clear the selected enrollment, closing out the form data state.
      router.push("/student/queries");
      router.refresh();
    } catch (err: unknown) {
      // what was typed and picked stays, so it can be sent again
      toast.error(
        err instanceof TypeError
          ? "Couldn't reach the server. Check your internet and try again. Nothing was sent."
          : err instanceof Error
            ? err.message
            : "Couldn't submit your query. Please try again.",
        { id: "query-submit" }
      );
    } finally {
      submittingRef.current = false;
      setIsSubmitting(false);
    }
  }

  function formatDate(dateStr: string) {
    return new Date(dateStr).toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  return (
    <div className="space-y-8">
      <div className="tams-pagehead">
        <div>
          <p className="tams-pagehead__eyebrow">STUDENT</p>
          <h1 className="tams-pagehead__title">My Queries</h1>
        </div>
        <Button onClick={() => setShowForm(!showForm)}>
          <Plus className="mr-2 h-4 w-4" />
          New Query
        </Button>
      </div>

      {showForm && (
        <Card data-edge>
          <CardHeader>
            <CardTitle>Submit a Query</CardTitle>
            <CardDescription>
              Select the course and assessment, then describe your concern.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label>Course</Label>
                    {isPending && <span className="tams-select__pending">Loading…</span>}
                  </div>
                  <select
                    value={selectedEnrollment}
                    disabled={isPending}
                    onChange={(e) => {
                      const val = e.target.value;
                      startTransition(() => {
                        if (val) {
                          router.push(`?enrollment=${val}`);
                        } else {
                          router.push(`/student/queries`);
                        }
                      });
                    }}
                    required
                    className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                  >
                    <option value="">Select...</option>
                    {enrollments.map((en) => (
                      <option key={en.id} value={en.id}>
                        {en.courses?.code} — {en.courses?.name} (Sec {en.sections?.name})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-2">
                  <Label>Assessment (optional)</Label>
                  <select
                    value={selectedAssessment}
                    onChange={(e) => setSelectedAssessment(e.target.value)}
                    disabled={!selectedEnrollment}
                    className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                  >
                    <option value="">General / None</option>
                    {assessments.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.title} ({a.type})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="space-y-2">
                <Label>Title</Label>
                <Input
                  value={formTitle}
                  onChange={(e) => setFormTitle(e.target.value)}
                  required
                  maxLength={150}
                  placeholder="e.g. Quiz 2 re-evaluation request"
                />
              </div>

              <div className="space-y-2">
                <Label>Description</Label>
                <textarea
                  value={formDescription}
                  onChange={(e) => setFormDescription(e.target.value)}
                  required
                  maxLength={3000}
                  rows={4}
                  placeholder="Explain your concern in detail..."
                  className="flex w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
                <p className="text-xs text-muted-foreground text-right">
                  {formDescription.length} / 3000
                </p>
              </div>

              <div className="space-y-2">
                <Label>Priority</Label>
                <select
                  value={formPriority}
                  onChange={(e) => setFormPriority(e.target.value)}
                  className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <option value="low">Low</option>
                  <option value="medium">Medium</option>
                  <option value="high">High</option>
                </select>
              </div>

              <div className="space-y-2">
                <Label>Attachments</Label>
                <AttachmentPicker files={attachments} onChange={setAttachments} onBusyChange={setPreparing} disabled={isSubmitting} />
              </div>

              <div className="flex flex-wrap gap-2">
                <Button type="submit" disabled={isSubmitting || preparing}>
                  {isSubmitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  {isSubmitting ? (attachments.length ? "Uploading…" : "Sending…") : "Submit Query"}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setShowForm(false)}
                >
                  Cancel
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      {initialQueries.length === 0 ? (
        <Card data-edge>
          <CardContent className="py-12 text-center">
            <p className="text-muted-foreground">
              You haven&apos;t submitted any queries yet.
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-4">
          {initialQueries.map((q) => (
            <Card
              data-edge
              key={q.id}
              id={`query-${q.id}`}
              className={cn(
                highlightId === q.id && "ring-2 ring-primary ring-offset-2 motion-safe:animate-pulse"
              )}
            >
              <CardHeader className="pb-3">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <CardTitle className="text-base">{q.title}</CardTitle>
                    <CardDescription className="mt-1">
                      {q.assessments?.title || "General query"} · {q.priority} priority · {q.enrollments?.sections?.name || "—"}
                    </CardDescription>
                  </div>
                  <span
                    className={cn(
                      "shrink-0 rounded-full border px-2.5 py-0.5 text-xs font-medium",
                      STATUS_COLORS[q.status] || ""
                    )}
                  >
                    {formatStatus(q.status)}
                  </span>
                </div>
              </CardHeader>
              <CardContent>
                <p className="text-sm text-muted-foreground whitespace-pre-wrap mb-2">
                  {q.description}
                </p>
                <div className="flex items-center justify-between">
                  <span className="text-xs text-muted-foreground">
                    {formatDate(q.created_at)}
                  </span>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setExpandedId(expandedId === q.id ? null : q.id)}
                  >
                    <MessageSquare className="mr-1 h-3.5 w-3.5" />
                    Thread
                    {(q.query_attachments?.length ?? 0) > 0 && (
                      <span className="ml-2 inline-flex items-center gap-0.5 text-muted-foreground">
                        <Paperclip className="h-3.5 w-3.5" aria-hidden="true" />
                        <span className="sr-only">Files:</span>
                        {q.query_attachments!.length}
                      </span>
                    )}
                  </Button>
                </div>
                <QueryThread queryId={q.id} isOpen={expandedId === q.id} attachmentCount={q.query_attachments?.length ?? 0} />
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
