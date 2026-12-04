// Matches the live database (see supabase/schema.sql).
// Regenerate: npx supabase gen types typescript --project-id <ID> --schema public
export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export interface Database {
  public: {
    Tables: {
      activity_logs: {
        Row: {
          action: string
          actor_id: string | null
          created_at: string
          entity_id: string | null
          entity_type: string
          id: string
          metadata: Json | null
        }
        Insert: {
          action: string
          actor_id?: string | null
          created_at?: string
          entity_id?: string | null
          entity_type: string
          id?: string
          metadata?: Json | null
        }
        Update: {
          action?: string
          actor_id?: string | null
          created_at?: string
          entity_id?: string | null
          entity_type?: string
          id?: string
          metadata?: Json | null
        }
        Relationships: [
          {
            foreignKeyName: "activity_logs_actor_id_fkey"
            columns: ["actor_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          }
        ]
      }
      assessments: {
        Row: {
          created_at: string
          id: string
          max_marks: number
          section_course_id: string
          title: string
          type: "assignment" | "quiz" | "mid" | "final" | "project" | "cp"
          updated_at: string
          weight: number
        }
        Insert: {
          created_at?: string
          id?: string
          max_marks: number
          section_course_id: string
          title: string
          type: "assignment" | "quiz" | "mid" | "final" | "project" | "cp"
          updated_at?: string
          weight: number
        }
        Update: {
          created_at?: string
          id?: string
          max_marks?: number
          section_course_id?: string
          title?: string
          type?: "assignment" | "quiz" | "mid" | "final" | "project" | "cp"
          updated_at?: string
          weight?: number
        }
        Relationships: [
          {
            foreignKeyName: "assessments_section_course_id_fkey"
            columns: ["section_course_id"]
            isOneToOne: false
            referencedRelation: "section_courses"
            referencedColumns: ["id"]
          }
        ]
      }
      courses: {
        Row: {
          code: string
          created_at: string
          enable_assignments: boolean
          enable_cp: boolean
          enable_quizzes: boolean
          enable_reeval: boolean
          id: string
          name: string
          updated_at: string
        }
        Insert: {
          code: string
          created_at?: string
          enable_assignments?: boolean
          enable_cp?: boolean
          enable_quizzes?: boolean
          enable_reeval?: boolean
          id?: string
          name: string
          updated_at?: string
        }
        Update: {
          code?: string
          created_at?: string
          enable_assignments?: boolean
          enable_cp?: boolean
          enable_quizzes?: boolean
          enable_reeval?: boolean
          id?: string
          name?: string
          updated_at?: string
        }
        Relationships: []
      }
      enrollments: {
        Row: {
          course_id: string
          created_at: string
          id: string
          section_id: string
          student_id: string
          status: string
          withdrawn_at: string | null
        }
        Insert: {
          course_id: string
          created_at?: string
          id?: string
          section_id: string
          student_id: string
          status?: string
          withdrawn_at?: string | null
        }
        Update: {
          course_id?: string
          created_at?: string
          id?: string
          section_id?: string
          student_id?: string
          status?: string
          withdrawn_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "enrollments_course_id_fkey"
            columns: ["course_id"]
            isOneToOne: false
            referencedRelation: "courses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "enrollments_section_id_fkey"
            columns: ["section_id"]
            isOneToOne: false
            referencedRelation: "sections"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "enrollments_student_id_fkey"
            columns: ["student_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          }
        ]
      }
      marks: {
        Row: {
          assessment_id: string
          created_at: string
          enrollment_id: string
          id: string
          score: number | null
          sheet_synced_score: number | null
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          assessment_id: string
          created_at?: string
          enrollment_id: string
          id?: string
          score?: number | null
          sheet_synced_score?: number | null
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          assessment_id?: string
          created_at?: string
          enrollment_id?: string
          id?: string
          score?: number | null
          sheet_synced_score?: number | null
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "marks_assessment_id_fkey"
            columns: ["assessment_id"]
            isOneToOne: false
            referencedRelation: "assessments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marks_enrollment_id_fkey"
            columns: ["enrollment_id"]
            isOneToOne: false
            referencedRelation: "enrollments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marks_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          }
        ]
      }
      notifications: {
        Row: {
          body: string | null
          created_at: string
          emailed_at: string | null
          id: string
          is_read: boolean
          recipient_id: string
          related_id: string | null
          title: string
          type: string
        }
        Insert: {
          body?: string | null
          created_at?: string
          emailed_at?: string | null
          id?: string
          is_read?: boolean
          recipient_id: string
          related_id?: string | null
          title: string
          type: string
        }
        Update: {
          body?: string | null
          created_at?: string
          emailed_at?: string | null
          id?: string
          is_read?: boolean
          recipient_id?: string
          related_id?: string | null
          title?: string
          type?: string
        }
        Relationships: [
          {
            foreignKeyName: "notifications_recipient_id_fkey"
            columns: ["recipient_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          }
        ]
      }
      profiles: {
        Row: {
          created_at: string
          email: string
          full_name: string
          id: string
          role: "ta" | "student"
          roll_number: string | null
          must_change_password: boolean
          marks_email: boolean
          updated_at: string
        }
        Insert: {
          created_at?: string
          email: string
          full_name: string
          id: string
          role: "ta" | "student"
          roll_number?: string | null
          must_change_password?: boolean
          marks_email?: boolean
          updated_at?: string
        }
        Update: {
          created_at?: string
          email?: string
          full_name?: string
          id?: string
          role?: "ta" | "student"
          roll_number?: string | null
          must_change_password?: boolean
          marks_email?: boolean
          updated_at?: string
        }
        Relationships: []
      }
      issue_reports: {
        Row: {
          category: "bug" | "display" | "login" | "suggestion" | "other"
          created_at: string
          id: string
          message: string
          page_url: string | null
          reporter_id: string
          resolved_at: string | null
          screenshot_paths: string[]
          status: "open" | "fixed"
          user_agent: string | null
        }
        Insert: {
          category: "bug" | "display" | "login" | "suggestion" | "other"
          created_at?: string
          id?: string
          message: string
          page_url?: string | null
          reporter_id: string
          resolved_at?: string | null
          screenshot_paths?: string[]
          status?: "open" | "fixed"
          user_agent?: string | null
        }
        Update: {
          category?: "bug" | "display" | "login" | "suggestion" | "other"
          created_at?: string
          id?: string
          message?: string
          page_url?: string | null
          reporter_id?: string
          resolved_at?: string | null
          screenshot_paths?: string[]
          status?: "open" | "fixed"
          user_agent?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "issue_reports_reporter_id_fkey"
            columns: ["reporter_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      user_seen: {
        Row: {
          key: string
          seen_at: string
          user_id: string
        }
        Insert: {
          key: string
          seen_at?: string
          user_id: string
        }
        Update: {
          key?: string
          seen_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "user_seen_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      push_subscriptions: {
        Row: {
          auth: string
          created_at: string
          endpoint: string
          id: string
          p256dh: string
          user_agent: string | null
          user_id: string
        }
        Insert: {
          auth: string
          created_at?: string
          endpoint: string
          id?: string
          p256dh: string
          user_agent?: string | null
          user_id: string
        }
        Update: {
          auth?: string
          created_at?: string
          endpoint?: string
          id?: string
          p256dh?: string
          user_agent?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "push_subscriptions_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      queries: {
        Row: {
          assessment_id: string | null
          created_at: string
          description: string
          enrollment_id: string
          id: string
          priority: "low" | "medium" | "high"
          status: "pending" | "in_review" | "resolved" | "rejected"
          student_id: string
          title: string
          updated_at: string
        }
        Insert: {
          assessment_id?: string | null
          created_at?: string
          description: string
          enrollment_id: string
          id?: string
          priority?: "low" | "medium" | "high"
          status?: "pending" | "in_review" | "resolved" | "rejected"
          student_id: string
          title: string
          updated_at?: string
        }
        Update: {
          assessment_id?: string | null
          created_at?: string
          description?: string
          enrollment_id?: string
          id?: string
          priority?: "low" | "medium" | "high"
          status?: "pending" | "in_review" | "resolved" | "rejected"
          student_id?: string
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "queries_assessment_id_fkey"
            columns: ["assessment_id"]
            isOneToOne: false
            referencedRelation: "assessments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "queries_enrollment_id_fkey"
            columns: ["enrollment_id"]
            isOneToOne: false
            referencedRelation: "enrollments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "queries_student_id_fkey"
            columns: ["student_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          }
        ]
      }
      query_attachments: {
        Row: {
          id: string
          query_id: string
          file_name: string | null
          file_url: string
          mime_type: string | null
          size_bytes: number | null
          created_at: string
        }
        Insert: {
          id?: string
          query_id: string
          file_name?: string | null
          file_url: string
          mime_type?: string | null
          size_bytes?: number | null
          created_at?: string
        }
        Update: {
          id?: string
          query_id?: string
          file_name?: string | null
          file_url?: string
          mime_type?: string | null
          size_bytes?: number | null
          created_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "query_attachments_query_id_fkey"
            columns: ["query_id"]
            isOneToOne: false
            referencedRelation: "queries"
            referencedColumns: ["id"]
          },
        ]
      }
      replies: {
        Row: {
          sender_id: string
          message: string
          created_at: string
          id: string
          query_id: string
        }
        Insert: {
          sender_id: string
          message: string
          created_at?: string
          id?: string
          query_id: string
        }
        Update: {
          sender_id?: string
          message?: string
          created_at?: string
          id?: string
          query_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "replies_sender_id_fkey"
            columns: ["sender_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "replies_query_id_fkey"
            columns: ["query_id"]
            isOneToOne: false
            referencedRelation: "queries"
            referencedColumns: ["id"]
          }
        ]
      }
      section_courses: {
        Row: {
          best_of_assignments: number | null
          best_of_quizzes: number | null
          quiz_total_weight: number | null
          assignment_total_weight: number | null
          course_id: string
          created_at: string
          id: string
          section_id: string
        }
        Insert: {
          best_of_assignments?: number | null
          best_of_quizzes?: number | null
          quiz_total_weight?: number | null
          assignment_total_weight?: number | null
          course_id: string
          created_at?: string
          id?: string
          section_id: string
        }
        Update: {
          best_of_assignments?: number | null
          best_of_quizzes?: number | null
          quiz_total_weight?: number | null
          assignment_total_weight?: number | null
          course_id?: string
          created_at?: string
          id?: string
          section_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "section_courses_course_id_fkey"
            columns: ["course_id"]
            isOneToOne: false
            referencedRelation: "courses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "section_courses_section_id_fkey"
            columns: ["section_id"]
            isOneToOne: false
            referencedRelation: "sections"
            referencedColumns: ["id"]
          }
        ]
      }
      sections: {
        Row: {
          created_at: string
          id: string
          name: string
          term_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          id?: string
          name: string
          term_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          name?: string
          term_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "sections_term_id_fkey"
            columns: ["term_id"]
            isOneToOne: false
            referencedRelation: "terms"
            referencedColumns: ["id"]
          }
        ]
      }
      terms: {
        Row: {
          created_at: string
          id: string
          is_active: boolean
          name: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          id?: string
          is_active?: boolean
          name: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          is_active?: boolean
          name?: string
          updated_at?: string
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      class_averages_for_section_course: {
        Args: {
          p_sc_id: string
        }
        Returns: {
          [key: string]: {
            avg: number | null
            high: number | null
            low: number | null
          }
        }
      }
      analytics_for_section_course: {
        Args: {
          p_sc_id: string
        }
        Returns: {
          students: {
            full_name: string
            roll_number: string
            graded: number
            obtained: number
            total_weight: number
            percentage: number | null
          }[]
          assessments: {
            id: string
            title: string
            type: "assignment" | "quiz" | "mid" | "final" | "project" | "cp"
            created_at: string
            total_marks: number
            weight: number
            avg: number | null
            high: number | null
            low: number | null
            graded: number
          }[]
          marks: {
            roll_number: string
            assessment_id: string
            score: number | null
            counted: boolean
          }[]
        }
      }
      get_class_average: {
        Args: {
          p_assessment_id: string
        }
        Returns: number
      }
      is_ta: {
        Args: Record<string, never>
        Returns: boolean
      }
      is_active_student: {
        Args: Record<string, never>
        Returns: boolean
      }
      current_user_role: {
        Args: Record<string, never>
        Returns: string
      }
      get_tas: {
        Args: Record<string, never>
        Returns: { id: string; full_name: string; role: string }[]
      }
      get_ta_contacts: {
        Args: Record<string, never>
        Returns: { id: string; full_name: string; email: string }[]
      }
      activate_term: {
        Args: {
          p_term_id: string
        }
        Returns: undefined
      }
      get_deletion_impact: {
        Args: {
          p_type: string
          p_id: string
        }
        Returns: Json
      }
      active_student_count: {
        Args: {
          p_section_ids: string[]
        }
        Returns: number
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

