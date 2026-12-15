import buddyScript from "~/fijian-apps/language-buddy/buddy.js?raw";
import buddyPage from "~/fijian-apps/language-buddy/index.html?raw";
import buddyStyle from "~/fijian-apps/language-buddy/style.css?raw";
import buddyTokens from "~/fijian-apps/language-buddy/tokens.txt?raw";
import voiceWorker from "~/fijian-apps/language-buddy/tts.js?raw";
import { can, type Staff } from "./roles";
import { requireStaff } from "./staff.server";

const PATH = "/admin/language-buddy";
const appCsp =
  "default-src 'self'; script-src 'self'; style-src 'self'; worker-src 'self'; connect-src 'self'; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
const workerCsp =
  "default-src 'none'; script-src 'self' https://cdn.jsdelivr.net 'wasm-unsafe-eval'; connect-src 'self' https://cdn.jsdelivr.net https://huggingface.co https://*.huggingface.co https://*.hf.co; worker-src 'self' blob:";
const headers = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "microphone=(self)",
};
type BuddyEnv = Env & {
  BUDDY_AZURE_KEY?: string;
  BUDDY_AZURE_HOST?: string;
  BUDDY_OPENAI_KEY?: string;
  BUDDY_PILOT_EMAIL?: string;
  BUDDY_PILOT_EMAILS?: string;
};
function pilotEmails(env: BuddyEnv) {
  return (env.BUDDY_PILOT_EMAILS || env.BUDDY_PILOT_EMAIL || "")
    .split(",")
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean);
}
export function canTryLanguageBuddy(env: BuddyEnv, actor: Staff) {
  if (env.ENVIRONMENT !== "staging") return false;
  const allowed = pilotEmails(env);
  return allowed.length > 0 ? allowed.includes(actor.email.toLowerCase()) : can(actor, "staff.manage");
}
type Turn = { role: "user" | "assistant"; content: string };
function failure(error: string, status: number) {
  return Response.json({ error }, { status, headers });
}
export function isBuddyPath(path: string) {
  return path === PATH || path.startsWith(`${PATH}/`);
}
function asset(content: string, type: string, csp = appCsp) {
  return new Response(content, { headers: { ...headers, "Content-Type": type, "Content-Security-Policy": csp } });
}
async function readBody(request: Request, max: number) {
  if (!request.body || Number(request.headers.get("Content-Length")) > max) throw new Error("Size");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        await reader.cancel();
        throw new Error("Size");
      }
      chunks.push(value);
    }
    const data = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      data.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return data;
  } finally {
    reader.releaseLock();
  }
}
function checkedTurns(body: Uint8Array): Turn[] | null {
  try {
    const value = JSON.parse(new TextDecoder().decode(body));
    if (typeof value?.text !== "string" || !value.text.trim() || value.text.length > 2500) return null;
    const raw = Array.isArray(value.history) ? value.history.slice(-6) : [];
    const turns: Turn[] = [];
    for (const h of raw) {
      if ((h?.role === "user" || h?.role === "assistant") && typeof h.text === "string" && h.text.length <= 2500) {
        turns.push({ role: h.role, content: h.text });
      }
    }
    return [...turns, { role: "user", content: value.text.trim() }];
  } catch {
    return null;
  }
}
const TEACHING_BRIEF =
  "Be NAISEMA Language Buddy. Reply in conversational Vosa Vakaviti. Briefly reflect what the speaker actually meant, then ask one natural follow-up. If a detail matters and is unclear, ask; don't invent it. Respect regional forms. Do not correct grammar unless asked, and never treat a transcription error as a learner's mistake. Interpret phrases in context, not as isolated word substitutions. Output only the words to be spoken.";
export async function serveLanguageBuddy(request: Request, env: BuddyEnv, path: string): Promise<Response> {
  const url = new URL(request.url);
  if (env.ENVIRONMENT !== "staging" || url.hostname !== env.ADMIN_HOSTNAME) return failure("Not found.", 404);
  let actor: Awaited<ReturnType<typeof requireStaff>>;
  try {
    actor = await requireStaff(env, request);
  } catch (error) {
    if (error instanceof Response) {
      if (request.method === "POST") return failure("Sign in with an approved staging account.", 403);
      if (error.status === 302)
        return new Response(null, { status: 302, headers: { ...headers, Location: "/admin/sign-in" } });
      return failure("This pilot is for approved staging staff.", 403);
    }
    return failure("Staging sign-in is temporarily unavailable.", 503);
  }
  if (!canTryLanguageBuddy(env, actor)) return failure("This pilot is not enabled for this account.", 403);
  const azureHost = env.BUDDY_AZURE_HOST?.trim().toLowerCase() ?? "";
  const ready = Boolean(
    pilotEmails(env).length > 0 &&
      env.BUDDY_AZURE_KEY &&
      env.BUDDY_OPENAI_KEY &&
      /^[a-z0-9][a-z0-9-]*\.cognitiveservices\.azure\.com$/.test(azureHost),
  );
  if (request.method === "GET" || request.method === "HEAD") {
    switch (path) {
      case PATH:
      case `${PATH}/`:
        return asset(buddyPage.replace("BUDDY_SETUP_STATUS", ready ? "ready" : "pending"), "text/html; charset=utf-8");
      case `${PATH}/buddy.js`:
        return asset(buddyScript, "text/javascript; charset=utf-8");
      case `${PATH}/style.css`:
        return asset(buddyStyle, "text/css; charset=utf-8");
      case `${PATH}/tts.js`:
        return asset(voiceWorker, "text/javascript; charset=utf-8", workerCsp);
      case `${PATH}/tokens.txt`:
        return asset(buddyTokens, "text/plain; charset=utf-8");
      default:
        return failure("Not found.", 404);
    }
  }
  if (request.method !== "POST") return failure("Method not allowed.", 405);
  if (request.headers.get("Origin") !== url.origin) return failure("Cross-site request refused.", 403);
  const transcribe = path === `${PATH}/transcribe`;
  const probe = path === `${PATH}/connection-check`;
  if (!probe && !transcribe && path !== `${PATH}/reply`) return failure("Not found.", 404);
  if ((!probe && !ready) || (probe && pilotEmails(env).length === 0))
    return failure("Staging credentials are not configured yet.", 503);
  const limiter = await env.FORM_RATE_LIMIT.limit({ key: `language-buddy|${actor.email}` }).catch(() => null);
  if (!limiter) return failure("The Buddy is temporarily unavailable.", 503);
  if (!limiter.success) return failure("Please wait one minute before the next request.", 429);
  if (probe) {
    // Fixed unauthenticated GET: no key, learner text, cookies, or audio.
    try {
      const response = await fetch("https://api.openai.com/v1/models", {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(8_000),
      });
      console.info("[language-buddy]", "openai-keyless", "http", response.status);
      await response.body?.cancel().catch(() => {});
      return Response.json({ text: `OpenAI answered the keyless check (HTTP ${response.status}).` }, { headers });
    } catch {
      console.warn("[language-buddy]", "openai-keyless", "connect");
      return failure("Staging could not reach OpenAI even without a key or message.", 502);
    }
  }
  const contentType = request.headers.get("Content-Type")?.split(";")[0].trim();
  if (contentType !== (transcribe ? "audio/wav" : "application/json"))
    return failure("Unexpected request format.", 415);
  let body: Uint8Array<ArrayBuffer>;
  try {
    body = await readBody(request, transcribe ? 1_500_000 : 32_000);
  } catch {
    return failure("That turn is too large. Try a shorter one.", 413);
  }
  const provider = transcribe ? "Azure Speech" : "OpenAI";
  const route = transcribe ? "transcribe" : "reply";
  let phase: "prepare" | "connect" | "read" = "prepare";
  let signal: AbortSignal | undefined;
  try {
    signal = AbortSignal.timeout(55_000);
    let r: Response;
    if (transcribe) {
      const view = new DataView(body.buffer);
      if (body.byteLength < 44 || view.getUint32(0) !== 0x52494646 || view.getUint32(8) !== 0x57415645) {
        return failure("Choose a WAV recording.", 400);
      }
      const form = new FormData();
      form.set("audio", new Blob([body], { type: "audio/wav" }), "clip.wav");
      form.set(
        "definition",
        JSON.stringify({ locales: ["fj-FJ"], enhancedMode: { enabled: true, task: "transcribe" } }),
      );
      phase = "connect";
      r = await fetch(`https://${azureHost}/speechtotext/transcriptions:transcribe?api-version=2025-10-15`, {
        method: "POST",
        body: form,
        headers: { "Ocp-Apim-Subscription-Key": env.BUDDY_AZURE_KEY?.trim() ?? "" },
        signal,
        redirect: "manual",
      });
    } else {
      const input = checkedTurns(body);
      if (!input) return failure("Add some Fijian text before sending.", 400);
      phase = "connect";
      r = await fetch("https://api.openai.com/v1/responses", {
        method: "POST",
        signal,
        redirect: "manual",
        headers: { Authorization: `Bearer ${env.BUDDY_OPENAI_KEY?.trim()}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "gpt-6.2-sol",
          instructions: TEACHING_BRIEF,
          input,
          store: false,
          max_output_tokens: 420,
        }),
      });
    }
    if (!r.ok) {
      // Only provider label and numeric status: never log payloads, headers, or provider bodies.
      console.warn("[language-buddy]", route, "provider-http", r.status);
      const hint =
        r.status === 401 || r.status === 403
          ? "Check the staging key and provider permissions."
          : r.status === 429
            ? "Check the provider’s quota, credit or usage limit."
            : "The provider declined the request.";
      return failure(`${provider} returned HTTP ${r.status}. ${hint}`, 502);
    }
    phase = "read";
    const j = (await r.json()) as {
      combinedPhrases?: { text?: string }[];
      phrases?: { text?: string }[];
      output?: { type?: string; content?: { type?: string; text?: string }[] }[];
    };
    const text = (
      transcribe
        ? j.combinedPhrases
            ?.map((p) => p.text)
            .join(" ")
            .trim() || j.phrases?.map((p) => p.text).join(" ")
        : j.output
            ?.filter((p) => p.type === "message")
            .flatMap((p) => p.content ?? [])
            .filter((p) => p.type === "output_text")
            .map((p) => p.text)
            .join(" ")
    )?.trim();
    return text
      ? Response.json({ text }, { headers })
      : failure("No words came back. Try speaking a little longer, or type your answer.", 422);
  } catch {
    const timedOut = signal?.aborted === true;
    console.warn("[language-buddy]", route, timedOut ? "timeout" : phase);
    if (timedOut) return failure(`${provider} did not respond before the staging timeout.`, 504);
    if (phase === "prepare") return failure(`Staging could not prepare the ${provider} request.`, 502);
    if (phase === "read") return failure(`Staging could not read the ${provider} response.`, 502);
    return failure(`The staging server could not connect to ${provider}.`, 502);
  }
}
