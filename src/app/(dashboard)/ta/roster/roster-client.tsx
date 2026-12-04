"use client";

import { useState, useEffect, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2, RefreshCw, CheckCircle2, AlertCircle, Search } from "lucide-react";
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
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { ResetPasswordButton } from "@/components/roster/reset-password-button";
import type { Database } from "@/types/database";

interface SyncStudentResult {
  email: string;
  rollNumber: string;
  fullName: string;
  outcome: "invited" | "existing" | "failed";
  detail?: string;
}

interface SyncResult {
  invited: SyncStudentResult[];
  existing: SyncStudentResult[];
  failed: SyncStudentResult[];
  gradesWritten: boolean;
  totalProcessed: number;
  missingFromSheet?: { enrollmentId: string; rollNumber: string; fullName: string }[];
  withdrawnInSheet?: { enrollmentId: string; rollNumber: string; fullName: string }[];
  rejectedScores?: { rollNo: string; assessment: string; value: string; reason: string }[];
  skippedAssessments?: string[];
  notInRoster?: { tab: string; rollNumbers: string[] }[];
  partial?: boolean;
  remaining?: number;
}

export type SectionCourseRow = Pick<Database["public"]["Tables"]["section_courses"]["Row"], "id" | "section_id" | "course_id"> & {
  sections: (Pick<Database["public"]["Tables"]["sections"]["Row"], "name"> & {
    terms: Pick<Database["public"]["Tables"]["terms"]["Row"], "name" | "is_active"> | null;
  }) | null;
  courses: Pick<Database["public"]["Tables"]["courses"]["Row"], "code" | "name"> | null;
};

export type EnrollmentRow = Pick<Database["public"]["Tables"]["enrollments"]["Row"], "id" | "status"> & {
  profiles: Pick<Database["public"]["Tables"]["profiles"]["Row"], "id" | "roll_number" | "full_name" | "email" | "must_change_password"> | null;
  marks: Pick<Database["public"]["Tables"]["marks"]["Row"], "assessment_id" | "score">[];
};

export type AssessmentRow = Pick<Database["public"]["Tables"]["assessments"]["Row"], "id" | "title" | "max_marks" | "type" | "created_at">;

interface Props {
  sections: SectionCourseRow[];
  selectedSectionCourseId: string;
  roster: EnrollmentRow[];
  assessments: AssessmentRow[];
  studentNotFound?: boolean;
  initialSearch?: string;
}

export default function RosterClient({
  sections,
  selectedSectionCourseId,
  roster,
  assessments,
  studentNotFound = false,
  initialSearch = "",
}: Props) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [sheetUrl, setSheetUrl] = useState("");
  const [searchQuery, setSearchQuery] = useState(initialSearch);
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncResult, setSyncResult] = useState<SyncResult | null>(null);
  const [mismatchMessage, setMismatchMessage] = useState("");
  const [isMismatchOpen, setIsMismatchOpen] = useState(false);

  useEffect(() => {
    setSearchQuery(initialSearch);
  }, [initialSearch]);

  useEffect(() => {
    if (!selectedSectionCourseId) {
      setSheetUrl("");
      return;
    }
    try {
      const saved = localStorage.getItem(`tams_sheet_url:${selectedSectionCourseId}`);
      setSheetUrl(saved || "");
    } catch {
      setSheetUrl("");
    }
  }, [selectedSectionCourseId]);

  async function handleSync(confirmMismatch = false) {
    if (!sheetUrl || !selectedSectionCourseId) return;
    
    if (!sheetUrl.includes("docs.google.com/spreadsheets/d/")) {
      toast.error("Invalid Google Sheets URL.");
      return;
    }

    setIsSyncing(true);
    setSyncResult(null);

    try {
      localStorage.setItem(`tams_sheet_url:${selectedSectionCourseId}`, sheetUrl);
    } catch {
      // Ignore localStorage write error
    }

    try {
      const res = await fetch("/api/sync/google", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sectionCourseId: selectedSectionCourseId,
          spreadsheetUrl: sheetUrl,
          confirmMismatch,
        }),
      });

      // a timeout returns an html error page, not json
      if (!(res.headers.get("content-type") || "").includes("application/json")) {
        throw new Error(
          res.status === 504 || res.status === 408
            ? "The sync took too long. Click Sync Now again to finish the rest."
            : `Server error (${res.status}). Please try again.`
        );
      }
      const data = await res.json();

      if (res.status === 409 && data.mismatch) {
        setMismatchMessage(data.error || "This sheet doesn't look like it belongs to this class.");
        setIsMismatchOpen(true);
        return;
      }

      if (!res.ok) {
        throw new Error(data.error || "Sync failed");
      }

      setSyncResult(data as SyncResult);

      const parts: string[] = [];
      if (data.invited?.length) parts.push(`${data.invited.length} created`);
      if (data.existing?.length) parts.push(`${data.existing.length} already existed`);
      if (data.failed?.length) parts.push(`${data.failed.length} failed`);
      if (data.gradesWritten) parts.push("grades pushed to sheet");
      toast.success(parts.length ? parts.join(", ") : "Sync complete — nothing to do");

      router.refresh();
    } catch (err: unknown) {
      if (err instanceof Error) toast.error(err.message);
    } finally {
      setIsSyncing(false);
    }
  }

  const query = searchQuery.trim().toLowerCase();
  const filterStudent = (r: EnrollmentRow) => {
    if (!query) return true;
    const roll = r.profiles?.roll_number?.toLowerCase() || "";
    const name = r.profiles?.full_name?.toLowerCase() || "";
    return roll.includes(query) || name.includes(query);
  };

  const activeStudents = roster.filter((r) => r.status === "active");
  const filteredActiveStudents = activeStudents.filter(filterStudent);

  const withdrawnStudents = roster.filter((r) => r.status === "withdrawn");
  const filteredWithdrawnStudents = withdrawnStudents.filter(filterStudent);

  return (
    <div className="space-y-8">
      <div className="tams-pagehead">
        <div>
          <p className="tams-pagehead__eyebrow">TEACHING ASSISTANT</p>
          <h1 className="tams-pagehead__title">Students</h1>
        </div>
        <p className="text-sm text-muted-foreground text-right hidden sm:block max-w-[250px]">
          Enrolled students and two-way sync with Google Sheets.
        </p>
      </div>

      {studentNotFound && (
        <div className="rounded-md border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-800 dark:text-amber-300">
          Couldn&apos;t find a class for that student. Search for them below.
        </div>
      )}

      <Card data-edge>
        <CardHeader>
          <CardTitle>Select Class & Sync</CardTitle>
          <CardDescription>
            Choose a section to sync its data with your instructor&apos;s Google Sheet.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="space-y-2">
            <Label>Section & Course</Label>
            <div className="flex items-center gap-2">
              <select
                value={selectedSectionCourseId}
                disabled={isPending}
                onChange={(e) => {
                  setSyncResult(null);
                  const val = e.target.value;
                  startTransition(() => {
                    if (val) {
                      router.push(`?sc=${val}`);
                    } else {
                      router.push(`/ta/roster`);
                    }
                  });
                }}
                className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
              >
                <option value="">Select...</option>
                {(() => {
                  const hasActiveTerm = sections.some((s) => s.sections?.terms?.is_active);
                  const renderOption = (s: SectionCourseRow) => {
                    const cName = s.courses?.name || "";
                    const shortName = cName.length > 40 ? cName.slice(0, 39) + "…" : cName;
                    return (
                      <option key={s.id} value={s.id}>
                        {s.sections?.terms?.name || "Term"} — Section {s.sections?.name || "Sec"} · {shortName || "Course"} ({s.courses?.code || "Code"})
                      </option>
                    );
                  };

                  if (!hasActiveTerm) {
                    return sections.map(renderOption);
                  }

                  const active = sections.filter((s) => s.sections?.terms?.is_active);
                  const past = sections.filter((s) => !s.sections?.terms?.is_active);

                  return (
                    <>
                      {active.map(renderOption)}
                      {past.length > 0 && (
                        <optgroup label="Past terms">
                          {past.map(renderOption)}
                        </optgroup>
                      )}
                    </>
                  );
                })()}
              </select>
              {isPending && <span className="tams-select__pending">Loading…</span>}
            </div>
          </div>

          {selectedSectionCourseId && (
            <div className="rounded-lg border bg-muted/20 p-6 space-y-4">
              <div>
                <h3 className="font-semibold text-lg flex items-center gap-2">
                  <RefreshCw className="h-5 w-5 text-primary" />
                  Live Google Sheets Sync
                </h3>
                <p className="text-sm text-muted-foreground mt-1">
                  Paste the full URL of the Google Sheet. When you click Sync:
                </p>
                <ul className="list-disc list-inside mt-2 ml-1 text-xs text-muted-foreground">
                  <li>Any new students in the sheet get a TAMS account.</li>
                  <li>Any grades recorded in TAMS are pushed to the sheet automatically.</li>
                  <li>
                    New accounts get the password Tams@&lt;roll-number&gt; and must change it on first login.
                  </li>
                </ul>
              </div>
              <div className="flex gap-4">
                <Input 
                  value={sheetUrl}
                  onChange={e => setSheetUrl(e.target.value)}
                  placeholder="https://docs.google.com/spreadsheets/d/1BxiMVs0Xra..."
                  className="flex-1"
                />
                <Button
                  onClick={() => handleSync()}
                  disabled={!sheetUrl || isSyncing}
                >
                  {isSyncing ? (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  ) : (
                    <RefreshCw className="mr-2 h-4 w-4" />
                  )}
                  Sync Now
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {syncResult && (
        <Card data-edge>
          <CardHeader>
            <CardTitle className="text-lg">Sync Results</CardTitle>
            <CardDescription>
              {syncResult.totalProcessed} student{syncResult.totalProcessed !== 1 ? "s" : ""} processed
              {syncResult.gradesWritten && " — grades updated in Google Sheet"}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {syncResult.partial && (
              <div 
                className="rounded-md border p-4 mb-4" 
                style={{ backgroundColor: 'var(--warning-soft, #fffbeb)', borderColor: 'var(--warning, #f59e0b)', color: 'var(--warning, #b45309)' }}
              >
                <div className="font-semibold flex items-center gap-2">
                  <AlertCircle className="h-5 w-5" />
                  Sync stopped early. {syncResult.remaining} students weren&apos;t processed yet. Click Sync Now again to finish.
                </div>
              </div>
            )}
            {syncResult.notInRoster && syncResult.notInRoster.length > 0 && (
              <div
                className="rounded-md border p-4 mb-4"
                style={{ backgroundColor: 'var(--warning-soft, #fffbeb)', borderColor: 'var(--warning, #f59e0b)', color: 'var(--warning, #b45309)' }}
              >
                <h4 className="font-semibold flex items-center gap-2 mb-2">
                  <AlertCircle className="h-5 w-5" />
                  Some roll numbers are in a marks tab but not in the roster (first tab).
                </h4>
                <div className="space-y-1 mb-2 text-sm">
                  {syncResult.notInRoster.map((t) => (
                    <div key={t.tab}>
                      <span className="font-medium">{t.tab}:</span> {t.rollNumbers.join(", ")}
                    </div>
                  ))}
                </div>
                <p className="text-sm font-medium opacity-90">
                  Their marks were not imported. Add them to the first tab of the sheet and sync again to enroll them.
                </p>
              </div>
            )}
            {((syncResult.rejectedScores && syncResult.rejectedScores.length > 0) || (syncResult.skippedAssessments && syncResult.skippedAssessments.length > 0)) && (
              <div 
                className="rounded-md border p-4 mb-4" 
                style={{ backgroundColor: 'var(--warning-soft, #fffbeb)', borderColor: 'var(--warning, #f59e0b)', color: 'var(--warning, #b45309)' }}
              >
                <h4 className="font-semibold flex items-center gap-2 mb-3">
                  <AlertCircle className="h-5 w-5" />
                  {syncResult.rejectedScores && syncResult.rejectedScores.length > 0 
                    ? `${syncResult.rejectedScores.length} score${syncResult.rejectedScores.length === 1 ? '' : 's'} in the sheet w${syncResult.rejectedScores.length === 1 ? 'as' : 'ere'} not imported.` 
                    : 'Some assessments were skipped.'}
                </h4>
                <div className="space-y-2 mb-2 max-h-[200px] overflow-y-auto">
                  {syncResult.rejectedScores?.map((r, i) => (
                    <div key={i} className="text-sm">
                      {r.rollNo} — {r.assessment}: &quot;{r.value}&quot; ({r.reason})
                    </div>
                  ))}
                  {syncResult.skippedAssessments?.map((s, i) => (
                    <div key={`s-${i}`} className="text-sm font-medium">
                      {s}: No matching tab found in the sheet.
                    </div>
                  ))}
                </div>
                <p className="text-sm font-medium opacity-90 mt-2">
                  The sheet still contains the bad value{syncResult.rejectedScores && syncResult.rejectedScores.length > 1 ? 's' : ''}. You must correct {syncResult.rejectedScores && syncResult.rejectedScores.length > 1 ? 'them' : 'it'} there.
                </p>
              </div>
            )}
            {syncResult.invited.length > 0 && (
              <div>
                <h4 className="font-medium text-sm text-primary mb-2">
                  Created ({syncResult.invited.length})
                </h4>
                <div className="rounded-md border">
                  {syncResult.invited.map((s, i) => (
                    <div key={i} className="tams-inset flex items-center gap-3 px-3 py-2 text-sm mb-2 last:mb-0">
                      <span className="font-mono text-xs">{s.rollNumber}</span>
                      <span>{s.fullName}</span>
                      <span className="text-muted-foreground text-xs ml-auto">{s.email}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {syncResult.existing.length > 0 && (
              <div>
                <h4 className="text-sm font-medium flex items-center gap-1.5 mb-2">
                  <CheckCircle2 className="h-4 w-4 text-blue-600" />
                  Already existed ({syncResult.existing.length})
                </h4>
                <div className="rounded-md border">
                  {syncResult.existing.map((s, i) => (
                    <div key={i} className="tams-inset flex items-center gap-3 px-3 py-2 text-sm mb-2 last:mb-0">
                      <span className="font-mono text-xs">{s.rollNumber}</span>
                      <span>{s.fullName}</span>
                      <span className="text-muted-foreground text-xs ml-auto">{s.detail}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {syncResult.failed.length > 0 && (
              <div>
                <h4 className="text-sm font-medium flex items-center gap-1.5 mb-2">
                  <AlertCircle className="h-4 w-4 text-red-600" />
                  Failed ({syncResult.failed.length})
                </h4>
                <div className="rounded-md border border-red-200">
                  {syncResult.failed.map((s, i) => (
                    <div key={i} className="tams-inset flex items-center gap-3 px-3 py-2 text-sm mb-2 last:mb-0">
                      <span className="font-mono text-xs">{s.rollNumber}</span>
                      <span>{s.fullName}</span>
                      <span className="text-red-600 text-xs ml-auto">{s.detail}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {syncResult.missingFromSheet && syncResult.missingFromSheet.length > 0 && (
              <MissingStudentsPanel 
                missingStudents={syncResult.missingFromSheet} 
                onWithdrawComplete={() => {
                  setSyncResult(prev => prev ? { ...prev, missingFromSheet: [] } : null);
                  router.refresh();
                }} 
              />
            )}

            {syncResult.withdrawnInSheet && syncResult.withdrawnInSheet.length > 0 && (
              <WithdrawnInSheetPanel
                withdrawnStudents={syncResult.withdrawnInSheet}
                onReactivateComplete={() => {
                  setSyncResult(prev => prev ? { ...prev, withdrawnInSheet: [] } : null);
                  router.refresh();
                }}
              />
            )}
          </CardContent>
        </Card>
      )}

      {selectedSectionCourseId && (
        <Card data-edge>
          <CardHeader>
            <CardTitle>Current List</CardTitle>
          </CardHeader>
          <CardContent>
            {roster.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No students enrolled in this section yet. Click Sync above to pull them from Google Sheets!
              </p>
            ) : (
              <>
                <div className="relative max-w-sm mb-4">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search by name or roll number"
                    className="pl-9"
                  />
                </div>

                {filteredActiveStudents.length === 0 ? (
                  <p className="text-sm text-muted-foreground py-2">
                    {query ? `No students match "${searchQuery}".` : "No active students."}
                  </p>
                ) : (
                  <div className="tams-table-wrap">
                    <table className="tams-table">
                      <thead>
                        <tr>
                          <th className="whitespace-nowrap">Roll Number</th>
                          <th className="whitespace-nowrap">Name</th>
                          <th className="whitespace-nowrap">Email</th>
                          <th className="whitespace-nowrap">Status</th>
                          {assessments.map(a => (
                            <th key={a.id} className="whitespace-nowrap tams-numeral">
                              {a.title} ({a.max_marks})
                            </th>
                          ))}
                          <th className="whitespace-nowrap"></th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredActiveStudents.map((r) => (
                          <tr key={r.id}>
                            <td className="whitespace-nowrap">{r.profiles?.roll_number}</td>
                            <td className="whitespace-nowrap">{r.profiles?.full_name}</td>
                            <td className="whitespace-nowrap">
                              {r.profiles?.email}
                            </td>
                            <td className="whitespace-nowrap">
                              {r.profiles?.must_change_password === true ? (
                                <span className="tams-pill" data-tone="open" data-tip="Must set a new password at next login">
                                  Needs new password
                                </span>
                              ) : (
                                <span className="tams-pill" data-tone="done">Active</span>
                              )}
                            </td>
                            {assessments.map(a => {
                              const mark = r.marks.find((m) => m.assessment_id === a.id);
                              const score = mark?.score;
                              return (
                                <td key={a.id} className="tams-numeral">
                                  {score !== null && score !== undefined ? score : "—"}
                                </td>
                              )
                            })}
                            <td className="whitespace-nowrap text-right">
                              {r.profiles?.id && r.profiles?.roll_number && r.profiles?.full_name && (
                                <ResetPasswordButton
                                  studentId={r.profiles.id}
                                  studentName={r.profiles.full_name}
                                  rollNumber={r.profiles.roll_number}
                                  onSuccess={() => router.refresh()}
                                />
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}
          </CardContent>
        </Card>
      )}

      {selectedSectionCourseId && withdrawnStudents.length > 0 && (
        <Card data-edge>
          <CardHeader>
            <CardTitle className="text-muted-foreground">Withdrawn ({withdrawnStudents.length})</CardTitle>
          </CardHeader>
          <CardContent>
            {filteredWithdrawnStudents.length === 0 ? (
              <p className="text-sm text-muted-foreground py-2">
                {`No students match "${searchQuery}".`}
              </p>
            ) : (
              <div className="tams-table-wrap opacity-75">
                <table className="tams-table">
                  <thead>
                    <tr>
                      <th className="whitespace-nowrap">Roll Number</th>
                      <th className="whitespace-nowrap">Name</th>
                      <th className="whitespace-nowrap">Status</th>
                      <th className="whitespace-nowrap"></th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredWithdrawnStudents.map((r) => (
                      <tr key={r.id}>
                        <td className="whitespace-nowrap">{r.profiles?.roll_number}</td>
                        <td className="whitespace-nowrap">{r.profiles?.full_name}</td>
                        <td className="whitespace-nowrap">
                          <span className="tams-pill" data-tone="late">Withdrawn</span>
                        </td>
                        <td className="whitespace-nowrap text-right">
                          <Button 
                            variant="outline" 
                            size="sm"
                            onClick={async () => {
                              try {
                                const res = await fetch("/api/admin/enrollments/withdraw", {
                                  method: "POST",
                                  headers: { "Content-Type": "application/json" },
                                  body: JSON.stringify({
                                    enrollmentIds: [r.id],
                                    status: "active"
                                  })
                                });
                                if (!res.ok) throw new Error("Failed to reactivate");
                                toast.success("Student reactivated");
                                router.refresh();
                              } catch (err) {
                                toast.error(err instanceof Error ? err.message : "Error");
                              }
                            }}
                          >
                            Reactivate
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      <AlertDialog open={isMismatchOpen} onOpenChange={setIsMismatchOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Check spreadsheet</AlertDialogTitle>
            <AlertDialogDescription>
              {mismatchMessage}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => handleSync(true)}>
              Sync anyway
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function MissingStudentsPanel({ 
  missingStudents, 
  onWithdrawComplete 
}: { 
  missingStudents: { enrollmentId: string; rollNumber: string; fullName: string }[];
  onWithdrawComplete: () => void;
}) {
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [isWithdrawing, setIsWithdrawing] = useState(false);

  const allSelected = missingStudents.length > 0 && selectedIds.size === missingStudents.length;

  const handleWithdraw = async () => {
    if (selectedIds.size === 0) return;
    setIsWithdrawing(true);
    try {
      const res = await fetch("/api/admin/enrollments/withdraw", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          enrollmentIds: Array.from(selectedIds),
          status: "withdrawn"
        })
      });
      if (!res.ok) throw new Error("Failed to withdraw students");
      toast.success("Students withdrawn successfully.");
      onWithdrawComplete();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Error withdrawing students");
    } finally {
      setIsWithdrawing(false);
    }
  };

  return (
    <div 
      className="mt-6 rounded-md border p-4" 
      style={{ backgroundColor: 'var(--warning-soft, #fffbeb)', borderColor: 'var(--warning, #f59e0b)', color: 'var(--warning, #b45309)' }}
    >
      <div className="flex items-center justify-between mb-3">
        <h4 className="font-semibold flex items-center gap-2">
          <AlertCircle className="h-5 w-5" />
          {missingStudents.length} student{missingStudents.length === 1 ? ' is' : 's are'} enrolled in TAMS but not in the sheet.
        </h4>
        <button
          type="button"
          onClick={() => {
            if (allSelected) {
              setSelectedIds(new Set());
            } else {
              setSelectedIds(new Set(missingStudents.map((s) => s.enrollmentId)));
            }
          }}
          className="text-xs font-medium underline underline-offset-2 hover:opacity-80"
        >
          {allSelected ? "Clear" : "Select all"}
        </button>
      </div>
      
      <div className="space-y-2 mb-4 max-h-[300px] overflow-y-auto bg-white/50 p-2 rounded border border-white/20">
        {missingStudents.map(s => (
          <div key={s.enrollmentId} className="flex items-center gap-2 text-sm text-black">
            <input 
              type="checkbox" 
              className="rounded"
              checked={selectedIds.has(s.enrollmentId)}
              onChange={(e) => {
                const next = new Set(selectedIds);
                if (e.target.checked) next.add(s.enrollmentId);
                else next.delete(s.enrollmentId);
                setSelectedIds(next);
              }}
            />
            <span className="font-mono text-muted-foreground">{s.rollNumber}</span>
            <span className="font-medium">{s.fullName}</span>
          </div>
        ))}
      </div>
      
      <p className="text-sm font-medium opacity-90 mb-4 max-w-2xl">
        Withdrawn students keep their grades and can still sign in to view them, 
        but are removed from the roster, analytics, and sheet sync.
      </p>
      
      <div className="flex gap-3">
        <Button 
          variant="outline" 
          onClick={handleWithdraw} 
          disabled={isWithdrawing || selectedIds.size === 0}
          className="bg-white hover:bg-red-50 text-red-600 hover:text-red-700 border-red-200"
        >
          {isWithdrawing ? "Processing..." : `Withdraw selected (${selectedIds.size})`}
        </Button>
        <Button 
          variant="ghost"
          onClick={() => onWithdrawComplete()} 
          disabled={isWithdrawing}
          style={{ color: 'var(--warning, #b45309)' }}
          className="hover:bg-black/5"
        >
          Keep all
        </Button>
      </div>
    </div>
  );
}

function WithdrawnInSheetPanel({ 
  withdrawnStudents, 
  onReactivateComplete 
}: { 
  withdrawnStudents: { enrollmentId: string; rollNumber: string; fullName: string }[];
  onReactivateComplete: () => void;
}) {
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [isReactivating, setIsReactivating] = useState(false);

  const allSelected = withdrawnStudents.length > 0 && selectedIds.size === withdrawnStudents.length;

  const handleReactivate = async () => {
    if (selectedIds.size === 0) return;
    setIsReactivating(true);
    try {
      const res = await fetch("/api/admin/enrollments/withdraw", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          enrollmentIds: Array.from(selectedIds),
          status: "active"
        })
      });
      if (!res.ok) throw new Error("Failed to reactivate students");
      toast.success("Students reactivated successfully.");
      onReactivateComplete();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Error reactivating students");
    } finally {
      setIsReactivating(false);
    }
  };

  return (
    <div 
      className="mt-6 rounded-md border p-4" 
      style={{ backgroundColor: 'var(--info-soft, #eff6ff)', borderColor: 'var(--info, #3b82f6)', color: 'var(--info, #1d4ed8)' }}
    >
      <div className="flex items-center justify-between mb-3">
        <h4 className="font-semibold flex items-center gap-2">
          <AlertCircle className="h-5 w-5" />
          These withdrawn students are in the sheet again.
        </h4>
        <button
          type="button"
          onClick={() => {
            if (allSelected) {
              setSelectedIds(new Set());
            } else {
              setSelectedIds(new Set(withdrawnStudents.map((s) => s.enrollmentId)));
            }
          }}
          className="text-xs font-medium underline underline-offset-2 hover:opacity-80"
        >
          {allSelected ? "Clear" : "Select all"}
        </button>
      </div>
      
      <div className="space-y-2 mb-4 max-h-[300px] overflow-y-auto bg-white/50 p-2 rounded border border-white/20">
        {withdrawnStudents.map(s => (
          <div key={s.enrollmentId} className="flex items-center gap-2 text-sm text-black">
            <input 
              type="checkbox" 
              className="rounded"
              checked={selectedIds.has(s.enrollmentId)}
              onChange={(e) => {
                const next = new Set(selectedIds);
                if (e.target.checked) next.add(s.enrollmentId);
                else next.delete(s.enrollmentId);
                setSelectedIds(next);
              }}
            />
            <span className="font-mono text-muted-foreground">{s.rollNumber}</span>
            <span className="font-medium">{s.fullName}</span>
          </div>
        ))}
      </div>
      
      <div className="flex gap-3">
        <Button 
          variant="outline" 
          onClick={handleReactivate} 
          disabled={isReactivating || selectedIds.size === 0}
          className="bg-white hover:bg-blue-50 text-blue-600 hover:text-blue-700 border-blue-200"
        >
          {isReactivating ? "Processing..." : `Reactivate selected (${selectedIds.size})`}
        </Button>
      </div>
    </div>
  );
}
