# Database files

| File | What it is |
| --- | --- |
| `schema.sql` | The whole database in one file, as it is live today. Only for setting up a brand new, empty Supabase project. **Never run it on the live database.** |
| `migrations/` | Every change made to the live database, in the order it was run. |

## Adding a change

1. Make a new file in `migrations/` named `YYYYMMDD_NN_short_name.sql`, with the next number.
2. Run it once in the Supabase SQL Editor.
3. Update `schema.sql` so it matches (put each piece in its section: tables, indexes, functions, triggers, row level security, table access, storage).

## Migrations so far

| # | File | What it does |
| --- | --- | --- |
| 01 | `20261023_01_new_users_start_as_students.sql` | New sign-ups are always students; a TA is set by hand |
| 02 | `20261023_02_users_read_own_profile.sql` | Users can always read their own profile |
| 03 | `20261023_03_functions_logged_in_only.sql` | Only logged in users can call database functions |
| 04 | `20261023_04_enroll_check_ignores_withdrawn.sql` | Withdrawn enrollments don't block enrolling in another section |
| 05 | `20261023_05_analytics_ignore_cleared_marks.sql` | Cleared marks don't count in analytics |
| 06 | `20261023_06_best_of_quizzes_and_assignments.sql` | Best of N quizzes / assignments per class |
| 07 | `20261024_07_category_total_weights.sql` | Total weight per category, split across its assessments automatically |
| 08 | `20261116_08_issue_reports.sql` | Students can report problems with the site |
| 09 | `20261116_09_issue_report_screenshots.sql` | Up to 3 screenshots per issue report |
| 10 | `20261122_10_seen_updates_and_report_access.sql` | Remembers which updates each user has seen; fixes issue report access |
| 11 | `20261122_11_daily_marks_email.sql` | Daily "new marks" email support |
| 12 | `20261122_12_push_notifications.sql` | Phone and laptop push notifications |
| 13 | `20261204_13_query_attachments.sql` | Students can add photos or PDFs to a query |
