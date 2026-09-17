import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const allowedOrigins = new Set([
  "https://axels-slakt.vercel.app",
  "http://127.0.0.1:4173",
  "http://localhost:4173",
]);
try {
  allowedOrigins.add(new URL(Deno.env.get("SITE_URL") || "https://axels-slakt.vercel.app").origin);
} catch {
  // The configured production URL is validated again when the invite is created.
}

function corsHeaders(request: Request) {
  const origin = request.headers.get("origin") || "";
  const allowedOrigin = allowedOrigins.has(origin) ? origin : "https://axels-slakt.vercel.app";
  return {
    "Access-Control-Allow-Origin": allowedOrigin,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Content-Type": "application/json",
    "Vary": "Origin",
  };
}

function response(request: Request, status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders(request) });
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders(request) });
  if (request.method !== "POST") return response(request, 405, { error: "Method not allowed" });

  const authorization = request.headers.get("authorization") || "";
  const token = authorization.replace(/^Bearer\s+/i, "");
  if (!token) return response(request, 401, { error: "Du behöver logga in igen." });

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) return response(request, 500, { error: "Serverkonfiguration saknas." });

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: userData, error: userError } = await admin.auth.getUser(token);
  if (userError || !userData.user) return response(request, 401, { error: "Inloggningen är inte längre giltig." });

  const { data: profile, error: profileError } = await admin
    .from("profiles")
    .select("role")
    .eq("id", userData.user.id)
    .single();
  if (profileError || profile?.role !== "admin") return response(request, 403, { error: "Endast administratörer kan bjuda in redaktörer." });

  let payload: { email?: string; displayName?: string };
  try {
    payload = await request.json();
  } catch {
    return response(request, 400, { error: "Ogiltiga uppgifter." });
  }
  const email = String(payload.email || "").trim().toLowerCase();
  const displayName = String(payload.displayName || "").trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return response(request, 400, { error: "Ange en giltig e-postadress." });
  if (displayName.length < 2 || displayName.length > 120) return response(request, 400, { error: "Namnet behöver vara mellan 2 och 120 tecken." });

  const siteUrl = Deno.env.get("SITE_URL") || "https://axels-slakt.vercel.app";
  const { data: invited, error: inviteError } = await admin.auth.admin.inviteUserByEmail(email, {
    redirectTo: `${siteUrl.replace(/\/$/, "")}/admin/`,
    data: { display_name: displayName },
  });
  if (inviteError || !invited.user) {
    const message = /already|registered|exists/i.test(inviteError?.message || "")
      ? "Det finns redan ett konto med den e-postadressen. Ändra rollen i användarlistan i stället."
      : (inviteError?.message || "Inbjudan kunde inte skickas.");
    return response(request, 400, { error: message });
  }

  const { error: roleError } = await admin.from("profiles").update({
    display_name: displayName,
    email,
    role: "editor",
  }).eq("id", invited.user.id);
  if (roleError) return response(request, 500, { error: "Kontot skapades men redaktörsrollen kunde inte sparas." });

  return response(request, 200, {
    id: invited.user.id,
    email,
    displayName,
    role: "editor",
  });
});
