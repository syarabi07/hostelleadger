import { createClient } from "npm:@supabase/supabase-js@2";
import * as webpush from "jsr:@negrel/webpush";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const VAPID_SUBJECT = Deno.env.get("VAPID_SUBJECT") || "mailto:admin@hostelledger.app";

const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

function corsHeadersFor(req: Request): Record<string, string> {
  const origin = req.headers.get("origin");
  const headers: Record<string, string> = {
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Vary": "Origin",
  };
  if (origin && /^https?:\/\//i.test(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return headers;
}

function jsonResponse(req: Request, body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeadersFor(req),
      "Content-Type": "application/json",
    },
  });
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function getConfigRow() {
  const { data, error } = await admin
    .from("push_config")
    .select("id, vapid_keys, cron_secret")
    .eq("id", "default")
    .maybeSingle();

  if (error) throw new Error("Failed to read push_config: " + error.message);
  if (data) return data;

  const { data: created, error: insertErr } = await admin
    .from("push_config")
    .insert({ id: "default", vapid_keys: null })
    .select("id, vapid_keys, cron_secret")
    .single();

  if (insertErr) throw new Error("Failed to initialize push_config: " + insertErr.message);
  return created;
}

async function getPushContext() {
  const envVapidRaw = Deno.env.get("VAPID_KEYS_JSON");
  let rawKeys: unknown = envVapidRaw ? JSON.parse(envVapidRaw) : null;

  if (!rawKeys) {
    const cfg = await getConfigRow();
    rawKeys = cfg.vapid_keys;

    if (!rawKeys) {
      const generated = await webpush.generateVapidKeys({ extractable: true });
      const exported = await webpush.exportVapidKeys(generated);

      // Race-safe conditional update so concurrent first calls converge on one keypair
      await admin
        .from("push_config")
        .update({ vapid_keys: exported })
        .eq("id", "default")
        .is("vapid_keys", null);

      const refreshed = await getConfigRow();
      rawKeys = refreshed.vapid_keys ?? exported;
    }
  }

  const vapidKeys = await webpush.importVapidKeys(
    rawKeys as webpush.ExportedVapidKeys,
  );
  const publicKey = await webpush.exportApplicationServerKey(vapidKeys);
  const appServer = await webpush.ApplicationServer.new({
    contactInformation: VAPID_SUBJECT,
    vapidKeys,
  });

  return { appServer, publicKey };
}

async function authenticateUser(req: Request) {
  const authHeader = req.headers.get("authorization") || "";
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  if (!token) return null;

  const { data, error } = await admin.auth.getUser(token);
  if (error || !data?.user) return null;
  return data.user;
}

function getLocalDateAndHour(timeZone: string): { date: string; hour: number } {
  let tz = (timeZone || "UTC").trim();
  try {
    Intl.DateTimeFormat("en-CA", { timeZone: tz });
  } catch {
    tz = "UTC";
  }

  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hour12: false,
  }).formatToParts(new Date());

  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== "literal") map[p.type] = p.value;
  }

  let hour = Number(map.hour);
  if (hour === 24) hour = 0;
  return {
    date: `${map.year}-${map.month}-${map.day}`,
    hour,
  };
}

function isGoneError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as {
    isGone?: () => boolean;
    statusCode?: number;
    response?: { status?: number };
  };
  if (typeof e.isGone === "function" && e.isGone()) return true;
  const status = e.statusCode ?? e.response?.status;
  return status === 404 || status === 410;
}

interface PushSubRow {
  endpoint: string;
  p256dh: string;
  auth: string;
  timezone?: string;
  last_meal_reminder_date?: string | null;
}

async function sendToSubscriptions(
  appServer: webpush.ApplicationServer,
  subs: PushSubRow[],
  payload: {
    title: string;
    body: string;
    tag: string;
    url: string;
    actor?: string;
    category?: string;
    date?: string;
    details?: string[];
    timestamp?: number;
  },
) {
  let sent = 0;
  const goneEndpoints: string[] = [];
  const deliveredEndpoints: string[] = [];
  const message = JSON.stringify(payload);

  await Promise.all(
    subs.map(async (row) => {
      try {
        const subscriber = appServer.subscribe({
          endpoint: row.endpoint,
          keys: {
            p256dh: row.p256dh,
            auth: row.auth,
          },
        });
        await subscriber.pushTextMessage(message, {});
        sent++;
        deliveredEndpoints.push(row.endpoint);
      } catch (err) {
        if (isGoneError(err)) {
          goneEndpoints.push(row.endpoint);
        } else {
          console.error("Push delivery error for endpoint:", row.endpoint, err);
        }
      }
    }),
  );

  if (goneEndpoints.length > 0) {
    await admin
      .from("push_subscriptions")
      .delete()
      .in("endpoint", goneEndpoints);
  }

  return { sent, pruned: goneEndpoints.length, deliveredEndpoints };
}

async function hasMealsOnDate(dateStr: string): Promise<boolean> {
  const { data, error } = await admin
    .from("entries")
    .select("data")
    .eq("date", dateStr)
    .eq("deleted", false);

  if (error) {
    console.error("Error checking entries for", dateStr, error);
    return true; // Fail safe: avoid false reminder if DB read fails
  }

  for (const row of data || []) {
    const meals = (row?.data as { meals?: Record<string, unknown> } | null)?.meals;
    if (!meals || typeof meals !== "object") continue;
    for (const val of Object.values(meals)) {
      if (Number(val) > 0) return true;
    }
  }
  return false;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeadersFor(req) });
  }

  try {
    const url = new URL(req.url);
    let body: Record<string, unknown> = {};
    if (req.method === "POST") {
      try {
        body = await req.json();
      } catch {
        body = {};
      }
    }

    const action = String(
      url.searchParams.get("action") || body.action || (req.method === "GET" ? "vapid-key" : ""),
    );

    if (action === "vapid-key") {
      const user = await authenticateUser(req);
      if (!user) return jsonResponse(req, { error: "Unauthorized" }, 401);

      const { publicKey } = await getPushContext();
      return jsonResponse(req, { publicKey });
    }

    if (action === "test") {
      const user = await authenticateUser(req);
      if (!user) return jsonResponse(req, { error: "Unauthorized" }, 401);

      const endpoint = typeof body.endpoint === "string" ? body.endpoint.trim() : "";
      let query = admin
        .from("push_subscriptions")
        .select("endpoint, p256dh, auth")
        .eq("user_id", user.id);

      if (endpoint) query = query.eq("endpoint", endpoint);

      const { data: subs, error } = await query;
      if (error) throw new Error(error.message);
      if (!subs || subs.length === 0) {
        return jsonResponse(req, { error: "No active push subscription found for this device." }, 404);
      }

      const { appServer } = await getPushContext();
      const result = await sendToSubscriptions(appServer, subs, {
        title: "Hostel Ledger",
        body: "Background notifications are active on this device.",
        tag: "hl-test",
        url: "./?page=settings",
      });
      return jsonResponse(req, { ok: true, sent: result.sent, pruned: result.pruned });
    }

    if (action === "notify-sync") {
      const user = await authenticateUser(req);
      if (!user) return jsonResponse(req, { error: "Unauthorized" }, 401);

      const senderEndpoint = typeof body.senderEndpoint === "string" ? body.senderEndpoint.trim() : "";
      const deviceName = typeof body.deviceName === "string" && body.deviceName.trim()
        ? body.deviceName.trim().slice(0, 48)
        : (typeof body.actor === "string" && body.actor.trim() ? body.actor.trim().slice(0, 48) : "A hostel mate");
      const summary = typeof body.summary === "string" && body.summary.trim()
        ? body.summary.trim().slice(0, 400)
        : "Updated meals or ledger entries.";
      const details = Array.isArray(body.details)
        ? body.details
            .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
            .map((x) => x.trim().slice(0, 180))
            .slice(0, 6)
        : [];
      const entryDate = typeof body.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.date.trim())
        ? body.date.trim()
        : undefined;
      const category = typeof body.category === "string" && body.category.trim()
        ? body.category.trim().slice(0, 24)
        : "sync";

      let query = admin
        .from("push_subscriptions")
        .select("endpoint, p256dh, auth")
        .eq("user_id", user.id)
        .eq("notify_sync_updates", true);

      if (senderEndpoint) {
        query = query.neq("endpoint", senderEndpoint);
      }

      const { data: subs, error } = await query;
      if (error) throw new Error(error.message);
      if (!subs || subs.length === 0) {
        return jsonResponse(req, { ok: true, sent: 0, pruned: 0 });
      }

      const { appServer } = await getPushContext();
      const now = Date.now();
      const hasActorPrefix = /^(done by|updated by)\b/i.test(summary) ||
        summary.toLowerCase().startsWith(deviceName.toLowerCase() + " ");
      const notifBody = hasActorPrefix ? summary : `Done by ${deviceName}: ${summary}`;
      const result = await sendToSubscriptions(appServer, subs, {
        title: `Updated by ${deviceName} · Hostel Ledger`,
        body: notifBody,
        tag: `hl-sync-${now}`,
        url: "./?page=history",
        actor: deviceName,
        category,
        date: entryDate,
        details,
        timestamp: now,
      });
      return jsonResponse(req, { ok: true, sent: result.sent, pruned: result.pruned });
    }

    if (action === "cron-meal-reminder") {
      const providedSecret = req.headers.get("x-cron-secret") || "";
      const cfg = await getConfigRow();
      if (!providedSecret || !cfg.cron_secret || !timingSafeEqual(providedSecret, cfg.cron_secret)) {
        return jsonResponse(req, { error: "Forbidden" }, 403);
      }

      const { data: subs, error } = await admin
        .from("push_subscriptions")
        .select("endpoint, p256dh, auth, timezone, last_meal_reminder_date")
        .eq("notify_meal_reminder", true);

      if (error) throw new Error(error.message);
      if (!subs || subs.length === 0) {
        return jsonResponse(req, { ok: true, checked: 0, sent: 0, pruned: 0 });
      }

      const mealCheckCache = new Map<string, boolean>();
      const dueByDate = new Map<string, PushSubRow[]>();

      for (const sub of subs) {
        const { date, hour } = getLocalDateAndHour(sub.timezone || "UTC");
        if (hour !== 23) continue;
        if (sub.last_meal_reminder_date === date) continue;

        let hasMeals = mealCheckCache.get(date);
        if (hasMeals === undefined) {
          hasMeals = await hasMealsOnDate(date);
          mealCheckCache.set(date, hasMeals);
        }
        if (hasMeals) continue;

        const list = dueByDate.get(date) || [];
        list.push(sub);
        dueByDate.set(date, list);
      }

      if (dueByDate.size === 0) {
        return jsonResponse(req, { ok: true, checked: subs.length, sent: 0, pruned: 0 });
      }

      const { appServer } = await getPushContext();
      let totalSent = 0;
      let totalPruned = 0;

      for (const [date, group] of dueByDate.entries()) {
        const result = await sendToSubscriptions(appServer, group, {
          title: "11 PM Meal Reminder",
          body: "Today's meals have not been added yet. Tap to record today's entry.",
          tag: `hl-meal-${date}`,
          url: "./?add=1",
          actor: "System",
          category: "reminder",
          date,
          details: [`No meal counts recorded yet for ${date}`],
          timestamp: Date.now(),
        });
        totalSent += result.sent;
        totalPruned += result.pruned;

        if (result.deliveredEndpoints.length > 0) {
          await admin
            .from("push_subscriptions")
            .update({ last_meal_reminder_date: date })
            .in("endpoint", result.deliveredEndpoints);
        }
      }

      return jsonResponse(req, {
        ok: true,
        checked: subs.length,
        sent: totalSent,
        pruned: totalPruned,
      });
    }

    return jsonResponse(req, { error: "Unknown action" }, 400);
  } catch (err) {
    console.error("push-notifications error:", err);
    return jsonResponse(
      req,
      { error: err instanceof Error ? err.message : "Internal server error" },
      500,
    );
  }
});
