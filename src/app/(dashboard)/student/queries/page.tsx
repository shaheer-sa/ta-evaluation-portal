import { createClient } from "@/lib/supabase/server";
import StudentQueriesClient from "./queries-client";
import type { EnrollmentRow, AssessmentRow } from "./queries-client";

interface PageProps {
  searchParams: Promise<{ enrollment?: string; open?: string }>;
}

export default async function StudentQueriesPage({ searchParams }: PageProps) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();

  if (!user) return null;

  const params = await searchParams;
  const selectedEnrollment = params.enrollment || "";
  const openQueryId = params.open;

  // the query list and the course list don't depend on each other
  const [{ data: rawQueries }, { data: rawEnrollments }] = await Promise.all([
    supabase
      .from("queries")
      .select(`
      id,
      title,
      description,
      priority,
      status,
      created_at,
      assessments:assessment_id ( title ),
      enrollments ( sections ( name ) ),
      query_attachments ( id )
    `)
      .eq("student_id", user.id)
      .order("created_at", { ascending: false }),
    supabase
      .from("enrollments")
      .select(`
      id,
      section_id,
      course_id,
      courses ( code, name ),
      sections ( name )
    `)
      .eq("student_id", user.id),
  ]);

  const enrollments = (rawEnrollments as unknown as EnrollmentRow[]) || [];

  let assessments: AssessmentRow[] = [];
  if (selectedEnrollment) {
    const enrollment = enrollments.find(e => e.id === selectedEnrollment);
    if (enrollment) {
      // one query: assessments of the class this enrollment belongs to
      const { data: assessData } = await supabase
        .from("assessments")
        .select("id, title, type, section_courses!inner ( section_id, course_id )")
        .eq("section_courses.section_id", enrollment.section_id || "")
        .eq("section_courses.course_id", enrollment.course_id || "")
        .order("created_at", { ascending: true });
      assessments = ((assessData || []) as { id: string; title: string; type: string }[]).map(
        ({ id, title, type }) => ({ id, title, type })
      ) as unknown as AssessmentRow[];
    }
  }

  return (
    <StudentQueriesClient 
      initialQueries={(rawQueries as unknown as React.ComponentProps<typeof StudentQueriesClient>["initialQueries"]) || []}
      enrollments={enrollments}
      assessments={assessments}
      selectedEnrollment={selectedEnrollment}
      openQueryId={openQueryId}
    />
  );
}
