import { cookies } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { rankStudents } from "@/lib/grading/analytics-rank";
import { sortAssessments } from "@/lib/grading/assessment-order";
import type { PickerOption } from "./section-picker";
import type { StudentPerformance, AssessmentPerformance, MarkEntry } from "./performance-table";

/** the class picked last on Analytics, so coming back opens it again */
export const LAST_CLASS_COOKIE = "tams-analytics-sc";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** ?sc from the link, or the class picked last time (only if it's still in the term) */
export async function pickClass(scParam: string, options: PickerOption[]) {
  if (scParam) return scParam;
  const last = (await cookies()).get(LAST_CLASS_COOKIE)?.value || "";
  return UUID.test(last) && options.some((o) => o.id === last) ? last : "";
}

/** the active term's classes, and (when one is picked) its students, assessments and marks */
export async function loadClass(scParam: string) {
  const supabase = await createClient();
  // start the class numbers right away (when a class is in the link) so they load
  // while the term and sections are fetched, instead of after them
  const early = scParam ? supabase.rpc("analytics_for_section_course", { p_sc_id: scParam }).then((r) => r) : null;

  const { data: activeTerm } = await supabase
    .from("terms")
    .select("id, name, sections ( id, name, section_courses ( id, best_of_quizzes, best_of_assignments, quiz_total_weight, assignment_total_weight, courses ( code, name ) ) )")
    .eq("is_active", true)
    .single();
  if (!activeTerm) return { kind: "no-term" as const };
  const sections = activeTerm.sections || [];
  if (sections.length === 0) return { kind: "no-sections" as const, termName: activeTerm.name };

  const options: PickerOption[] = [];
  for (const sec of sections) {
    for (const sc of sec.section_courses || []) {
      if (sc?.courses?.code) options.push({ id: sc.id, section: sec.name, code: sc.courses.code, name: sc.courses.name || "" });
    }
  }
  options.sort(
    (x, y) => x.section.localeCompare(y.section, undefined, { numeric: true }) || x.code.localeCompare(y.code, undefined, { numeric: true })
  );

  const scId = await pickClass(scParam, options);
  if (!scId) return { kind: "pick" as const, termName: activeTerm.name, options };

  const { data: rpcData, error } = await (early ?? supabase.rpc("analytics_for_section_course", { p_sc_id: scId }));
  if (error || !rpcData) return { kind: "error" as const, termName: activeTerm.name, options };

  const { students, assessments, marks } = rpcData as {
    students: StudentPerformance[];
    assessments: AssessmentPerformance[];
    marks: MarkEntry[];
  };
  const selectedSc = sections.flatMap((sec) => sec.section_courses || []).find((sc) => sc?.id === scId);
  const bestOf = { quiz: selectedSc?.best_of_quizzes ?? null, assignment: selectedSc?.best_of_assignments ?? null };
  // rank against the same total for everyone (missing marks count as 0),
  // not by the percentage of whatever happens to be marked
  const { ranked, possible, marked } = rankStudents(students || [], assessments || [], bestOf);
  const option = options.find((o) => o.id === scId);

  return {
    kind: "class" as const,
    termName: activeTerm.name,
    options,
    scId,
    classLabel: option ? `${option.section} ${option.code}` : "this class",
    performance: ranked,
    possible,
    marked,
    assessments: assessments || [],
    sortedAssessments: sortAssessments(assessments || []),
    marks: marks || [],
    bestOf,
    categoryTotals: {
      quiz: selectedSc?.quiz_total_weight != null ? Number(selectedSc.quiz_total_weight) : null,
      assignment: selectedSc?.assignment_total_weight != null ? Number(selectedSc.assignment_total_weight) : null,
    },
  };
}
