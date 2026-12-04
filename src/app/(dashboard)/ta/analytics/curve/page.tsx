import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { CurvePlanner } from "../curve-planner";
import { loadClass } from "../load-class";

export default async function CurvePlannerPage(props: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const searchParams = await props.searchParams;
  const scParam = typeof searchParams.sc === "string" ? searchParams.sc : "";
  const data = await loadClass(scParam);

  const back = (
    <Link
      href={data.kind === "class" ? `/ta/analytics?sc=${data.scId}` : "/ta/analytics"}
      className="inline-flex items-center gap-1 rounded text-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <ArrowLeft className="h-4 w-4" aria-hidden="true" /> Back to Analytics
    </Link>
  );

  return (
    <div className="space-y-6">
      {back}
      <div className="tams-pagehead">
        <div>
          <p className="tams-pagehead__eyebrow">ANALYTICS</p>
          <h1 className="tams-pagehead__title">Curve planner</h1>
        </div>
        {data.kind === "class" && <p className="text-sm text-muted-foreground text-right">{data.classLabel}</p>}
      </div>
      {data.kind === "class" ? (
        <CurvePlanner
          key={data.scId}
          scId={data.scId}
          classLabel={data.classLabel}
          students={data.performance}
          assessments={data.sortedAssessments}
          marks={data.marks}
          bestOf={data.bestOf}
          categoryTotals={data.categoryTotals}
        />
      ) : (
        <Card>
          <CardContent className="py-12 text-center text-muted-foreground">
            {data.kind === "error"
              ? "This class couldn't be loaded. Go back to Analytics and pick it again."
              : "Pick a class on Analytics first, then open the curve planner from there."}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
