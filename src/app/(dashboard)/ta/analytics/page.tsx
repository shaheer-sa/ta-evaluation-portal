import Link from "next/link";
import { ChevronRight, Sparkles } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { SectionPicker } from "./section-picker";
import { possibleByType } from "@/lib/grading/analytics-rank";
import { AssessmentStats } from "./assessment-stats";
import { FeatureNote } from "@/components/updates/feature-note";
import { TopStudents } from "./top-students";
import { ClassAverages } from "./class-averages";
import { PerformanceTable } from "./performance-table";
import { loadClass } from "./load-class";

function Head({ termName }: { termName?: string }) {
  return (
    <div className="tams-pagehead">
      <div>
        <p className="tams-pagehead__eyebrow">TEACHING ASSISTANT</p>
        <h1 className="tams-pagehead__title">Analytics</h1>
      </div>
      {termName && <p className="text-sm text-muted-foreground text-right hidden sm:block">Performance analysis for {termName}.</p>}
    </div>
  );
}

function Message({ children }: { children: React.ReactNode }) {
  return (
    <Card>
      <CardContent className="py-12 text-center text-muted-foreground">{children}</CardContent>
    </Card>
  );
}

export default async function AnalyticsPage(props: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const searchParams = await props.searchParams;
  const scParam = typeof searchParams.sc === "string" ? searchParams.sc : "";
  // ?student=<roll>: open the page already searched to that student
  const focusRoll = typeof searchParams.student === "string" ? searchParams.student.trim().slice(0, 40) : "";

  const data = await loadClass(scParam);

  if (data.kind === "no-term") {
    return (
      <div className="space-y-8">
        <Head />
        <Message>No active term found. Create and activate a term to see analytics.</Message>
      </div>
    );
  }
  if (data.kind === "no-sections") {
    return (
      <div className="space-y-8">
        <Head termName={data.termName} />
        <Message>No sections found in the active term.</Message>
      </div>
    );
  }
  if (data.kind !== "class") {
    return (
      <div className="space-y-8">
        <Head termName={data.termName} />
        <SectionPicker options={data.options} current="" />
        <Message>{data.kind === "error" ? "This class couldn't be loaded. Pick it again or reload the page." : "Select a section to view performance"}</Message>
      </div>
    );
  }

  const { scId, performance, sortedAssessments, marks, bestOf } = data;
  const top3 = performance.filter((p) => p.overall !== null).slice(0, 3);

  return (
    <div className="space-y-8">
      <Head termName={data.termName} />

      <SectionPicker options={data.options} current={scId} />

      <TopStudents students={top3} />

      <ClassAverages students={performance} assessments={sortedAssessments} marks={marks} bestOf={bestOf} scId={scId} />

      <Link
        href={`/ta/analytics/curve?sc=${scId}`}
        className="group flex items-center justify-between gap-3 rounded-xl border bg-card p-4 transition-colors hover:border-primary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="flex min-w-0 items-center gap-3">
          <Sparkles className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
          <span className="min-w-0">
            <span className="block text-base font-semibold">Curve planner</span>
            <span className="block text-xs text-muted-foreground">Plan extra marks to reach a class average for {data.classLabel}.</span>
          </span>
        </span>
        <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
      </Link>

      <AssessmentStats
        assessments={sortedAssessments}
        marks={marks}
        names={Object.fromEntries(performance.map((p) => [p.roll_number, p.full_name]))}
        scId={scId}
      />

      <PerformanceTable
        students={performance}
        sortedAssessments={sortedAssessments}
        marks={marks}
        possible={data.possible}
        marked={data.marked}
        possibleTypes={possibleByType(data.assessments, bestOf)}
        scId={scId}
        initialStudent={focusRoll || undefined}
        filterNote={
          <div key="analytics-notes" className="space-y-2">
            <FeatureNote id="analytics-filters" />
            <FeatureNote id="analytics-filter-conditions" />
          </div>
        }
      />
    </div>
  );
}
