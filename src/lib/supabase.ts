// Browser client for the app — backed by Lovable Cloud (auto-configured).
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabase as cloudClient } from "@/integrations/supabase/client";

export const supabase = cloudClient as unknown as SupabaseClient;

export function isSupabaseConfigured(): boolean {
  return true;
}
export async function bootstrapSupabase(): Promise<boolean> {
  return true;
}
export async function initSupabase(): Promise<boolean> {
  return true;
}
