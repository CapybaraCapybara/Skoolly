import { AuthClient } from "@supabase/auth-js";

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL || "https://aeezbhgzihgxtzibglrr.supabase.co";
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY || "YOUR_SUPABASE_ANON_KEY_HERE";

// The site only signs people in. These are the options supabase-js's createClient gave its auth client,
// with the same storage key, so a session saved before this change is still found.
export const supabase = {
  auth: new AuthClient({
    url: `${SUPABASE_URL}/auth/v1`,
    headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}` },
    storageKey: `sb-${new URL(SUPABASE_URL).hostname.split(".")[0]}-auth-token`,
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: true,
  }),
};
