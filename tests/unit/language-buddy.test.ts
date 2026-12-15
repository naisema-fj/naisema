import { afterEach, describe, expect, it, vi } from "vitest";
import { serveLanguageBuddy } from "../../app/lib/language-buddy.server";

const auth = vi.hoisted(() => vi.fn());
vi.mock("../../app/lib/staff.server", () => ({ requireStaff: auth }));
const host = "admin.staging.naisema.test";
const origin = `https://${host}`;
const path = "/admin/language-buddy";
const setup = () => ({
  ENVIRONMENT: "staging",
  ADMIN_HOSTNAME: host,
  BUDDY_PILOT_EMAIL: "owner@example.test",
  BUDDY_PILOT_EMAILS: "",
  BUDDY_AZURE_KEY: "fake-azure-key",
  BUDDY_AZURE_HOST: "fixture.cognitiveservices.azure.com",
  BUDDY_OPENAI_KEY: "fake-openai-key",
  FORM_RATE_LIMIT: { limit: vi.fn(async () => ({ success: true })) },
});
const env = (b = setup()) => b as unknown as Parameters<typeof serveLanguageBuddy>[1];
const owner = () => auth.mockResolvedValue({ email: "owner@example.test" });
const get = (p = path) => new Request(origin + p);
function reply() {
  return new Request(`${origin}${path}/reply`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ text: "Au a lako ki baravi." }),
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  auth.mockReset();
});

describe("staff-only staging language buddy", () => {
  it("refuses production, the public host, signed-out callers, and other admins", async () => {
    owner();
    expect((await serveLanguageBuddy(get(), env({ ...setup(), ENVIRONMENT: "production" }), path)).status).toBe(404);
    expect((await serveLanguageBuddy(new Request(`https://staging.naisema.test${path}`), env(), path)).status).toBe(
      404,
    );
    expect(auth).not.toHaveBeenCalled();
    auth.mockRejectedValue(new Response(null, { status: 302 }));
    expect((await serveLanguageBuddy(get(), env(), path)).headers.get("Location")).toBe("/admin/sign-in");
    expect((await serveLanguageBuddy(reply(), env(), `${path}/reply`)).status).toBe(403);
    auth.mockResolvedValue({ email: "other@example.test" });
    expect((await serveLanguageBuddy(get(), env(), path)).status).toBe(403);
  });

  it("gives named staff access without granting admin rights, and denies unlisted admins", async () => {
    const staging = env({
      ...setup(),
      BUDDY_PILOT_EMAILS: "owner@example.test, reviewer@example.test , editor@example.test",
    });
    auth.mockResolvedValue({ email: "reviewer@example.test", roles: ["reviewer"] });
    expect((await serveLanguageBuddy(get(), staging, path)).status).toBe(200);
    auth.mockResolvedValue({ email: "editor@example.test", roles: ["editor"] });
    expect((await serveLanguageBuddy(get(), staging, path)).status).toBe(200);
    auth.mockResolvedValue({ email: "other@example.test", roles: ["admin"] });
    expect((await serveLanguageBuddy(get(), staging, path)).status).toBe(403);
  });

  it("never includes the staging secrets in the browser and does not call providers while unset", async () => {
    owner();
    const upstream = vi.fn();
    vi.stubGlobal("fetch", upstream);
    const page = await serveLanguageBuddy(get(), env(), path);
    const html = await page.text();
    expect(page.headers.get("Cache-Control")).toContain("no-store");
    expect(html).toContain('data-ready="ready"');
    expect(html).not.toContain("fake-openai-key");
    expect(html).not.toContain("fake-azure-key");
    expect((await serveLanguageBuddy(reply(), env({ ...setup(), BUDDY_OPENAI_KEY: "" }), `${path}/reply`)).status).toBe(
      503,
    );
    expect(upstream).not.toHaveBeenCalled();
  });

  it("relays only an authenticated checked turn and keeps the provider key server side", async () => {
    owner();
    const upstream = vi.fn(async (_url: string, _opts: RequestInit) =>
      Response.json({ output: [{ type: "message", content: [{ type: "output_text", text: "Na cava o a cakava?" }] }] }),
    );
    vi.stubGlobal("fetch", upstream);
    const result = await serveLanguageBuddy(reply(), env(), `${path}/reply`);
    expect((await result.json()) as object).toEqual({ text: "Na cava o a cakava?" });
    expect(upstream.mock.calls[0]?.[0]).toBe("https://api.openai.com/v1/responses");
    const options = upstream.mock.calls[0]?.[1];
    expect(new Headers(options?.headers).get("Authorization")).toBe("Bearer fake-openai-key");
    expect(JSON.parse(String(options?.body))).toMatchObject({
      store: false,
      input: [{ role: "user", content: "Au a lako ki baravi." }],
    });
  });

  it("relays a WAV to the configured Azure Fijian endpoint", async () => {
    owner();
    const upstream = vi.fn(async (_url: string, _opts: RequestInit) =>
      Response.json({ combinedPhrases: [{ text: "Ni sa bula vinaka." }] }),
    );
    vi.stubGlobal("fetch", upstream);
    const audio = new Uint8Array(48);
    audio.set(new TextEncoder().encode("RIFF"), 0);
    audio.set(new TextEncoder().encode("WAVE"), 8);
    const r = new Request(`${origin}${path}/transcribe`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "audio/wav" },
      body: audio,
    });
    expect(await (await serveLanguageBuddy(r, env(), `${path}/transcribe`)).json()).toEqual({
      text: "Ni sa bula vinaka.",
    });
    expect(upstream.mock.calls[0]?.[0]).toMatch(/^https:\/\/fixture\.cognitiveservices\.azure\.com\//);
    const options = upstream.mock.calls[0]?.[1];
    expect(
      JSON.parse(String(options?.body instanceof FormData ? options.body.get("definition") : "null")),
    ).toMatchObject({ locales: ["fj-FJ"] });
  });

  it("identifies a staging connection error without exposing its details", async () => {
    owner();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("provider-private-details")));
    const response = await serveLanguageBuddy(reply(), env(), `${path}/reply`);
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "The staging server could not connect to OpenAI." });
  });

  it("reports the provider and status without copying its response body", async () => {
    owner();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("provider-private-details", { status: 401 })));
    const response = await serveLanguageBuddy(reply(), env(), `${path}/reply`);
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      error: "OpenAI returned HTTP 401. Check the staging key and provider permissions.",
    });
  });

  it("probes OpenAI without sending a secret, conversation, or audio", async () => {
    owner();
    const outbound = vi.fn(async (_url: string, _opts: RequestInit) => new Response("not authorised", { status: 401 }));
    vi.stubGlobal("fetch", outbound);
    const probe = () =>
      new Request(`${origin}${path}/connection-check`, { method: "POST", headers: { Origin: origin } });
    const r = await serveLanguageBuddy(probe(), env(), `${path}/connection-check`);
    expect(await r.json()).toEqual({ text: "OpenAI answered the keyless check (HTTP 401)." });
    expect(outbound).toHaveBeenCalledTimes(1);
    expect(outbound.mock.calls[0]?.[0]).toBe("https://api.openai.com/v1/models");
    expect(outbound.mock.calls[0]?.[1]).toMatchObject({ method: "GET", redirect: "manual" });
    expect(outbound.mock.calls[0]?.[1]?.headers).toBeUndefined();
    expect(outbound.mock.calls[0]?.[1]?.body).toBeUndefined();
    const blocked = await serveLanguageBuddy(
      probe(),
      env({ ...setup(), ENVIRONMENT: "production" }),
      `${path}/connection-check`,
    );
    expect(blocked.status).toBe(404);
    expect(outbound).toHaveBeenCalledTimes(1);
  });
});
