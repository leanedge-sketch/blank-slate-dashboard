
- Data layer: `src/lib/supabase.ts` re-exports the Lovable Cloud client; demo schema/seed lives in Cloud migrations (docs/*.sql remain the external-DB reference). Why: preview must run without hand-set secrets.
- Demo sign-in is on unless VITE_MOCK_AUTH=false; anon can read stock tables and call insert_intercompany_transfer. Why: stakeholder demo — tighten before production.
