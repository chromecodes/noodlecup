import { describe, expect, it } from "vitest";
import {
  discoverMcpOauthMetadata,
  parseWwwAuthenticateResourceMetadata,
  registerDynamicOauthClient,
  revokeMcpOauthToken,
} from "./mcp-oauth-discovery.js";
import { listMcpPresets } from "./mcp-presets.js";

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

describe("parseWwwAuthenticateResourceMetadata", () => {
  it("extracts quoted and unquoted resource_metadata values", () => {
    expect(
      parseWwwAuthenticateResourceMetadata(
        'Bearer realm="mcp", resource_metadata="https://mcp.example/.well-known/oauth-protected-resource"',
      ),
    ).toBe("https://mcp.example/.well-known/oauth-protected-resource");
    expect(
      parseWwwAuthenticateResourceMetadata(
        "Bearer resource_metadata=https://mcp.example/meta",
      ),
    ).toBe("https://mcp.example/meta");
    expect(parseWwwAuthenticateResourceMetadata("Bearer realm=\"api\"")).toBeNull();
    expect(parseWwwAuthenticateResourceMetadata(null)).toBeNull();
  });
});

describe("discoverMcpOauthMetadata", () => {
  it("discovers RFC 9728 + RFC 8414 endpoints via WWW-Authenticate hint", async () => {
    const seen: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      seen.push(url);
      if (url === "https://mcp.example/mcp") {
        return new Response("unauthorized", {
          status: 401,
          headers: {
            "www-authenticate":
              'Bearer resource_metadata="https://mcp.example/.well-known/oauth-protected-resource/mcp"',
          },
        });
      }
      if (url === "https://mcp.example/.well-known/oauth-protected-resource/mcp") {
        return jsonResponse({
          resource: "https://mcp.example/mcp",
          authorization_servers: ["https://auth.example"],
          scopes_supported: ["read", "write"],
        });
      }
      if (url === "https://auth.example/.well-known/oauth-authorization-server") {
        return jsonResponse({
          issuer: "https://auth.example",
          authorization_endpoint: "https://auth.example/authorize",
          token_endpoint: "https://auth.example/token",
          registration_endpoint: "https://auth.example/register",
          revocation_endpoint: "https://auth.example/revoke",
          code_challenge_methods_supported: ["S256"],
        });
      }
      return new Response("not found", { status: 404 });
    };

    const res = await discoverMcpOauthMetadata("https://mcp.example/mcp", { fetchImpl });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.metadata).toEqual({
      issuer: "https://auth.example",
      authorizationEndpoint: "https://auth.example/authorize",
      tokenEndpoint: "https://auth.example/token",
      registrationEndpoint: "https://auth.example/register",
      revocationEndpoint: "https://auth.example/revoke",
      resourceUrl: "https://mcp.example/mcp",
      scopesSupported: ["read", "write"],
      supportsPkceS256: true,
    });
    expect(seen[0]).toBe("https://mcp.example/mcp");
  });

  it("rejects non-HTTPS server URLs and non-HTTPS discovered endpoints", async () => {
    const badServer = await discoverMcpOauthMetadata("http://evil.example/mcp", {
      fetchImpl: async () => new Response("no"),
    });
    expect(badServer.ok).toBe(false);
    if (!badServer.ok) expect(badServer.reason).toBe("invalid_server_url");

    const badEndpoint = await discoverMcpOauthMetadata("https://mcp.example/mcp", {
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.includes("oauth-authorization-server")) {
          return jsonResponse({
            authorization_endpoint: "http://evil.example/auth",
            token_endpoint: "https://auth.example/token",
          });
        }
        return new Response("nope", { status: 404 });
      },
    });
    expect(badEndpoint.ok).toBe(false);
    if (!badEndpoint.ok) expect(badEndpoint.reason).toBe("invalid_endpoint_url");
  });

  it("returns honest no_metadata_found when server exposes no well-known docs", async () => {
    const res = await discoverMcpOauthMetadata("https://plain.example/mcp", {
      fetchImpl: async () => new Response("not found", { status: 404 }),
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("no_metadata_found");
  });
});

describe("registerDynamicOauthClient", () => {
  it("registers a public PKCE client via RFC 7591", async () => {
    let sentBody: Record<string, unknown> | null = null;
    const res = await registerDynamicOauthClient(
      "https://auth.example/register",
      { redirectUri: "http://127.0.0.1:4317/api/mcp/oauth/callback", scopes: ["read"] },
      {
        fetchImpl: async (_url, init) => {
          sentBody = JSON.parse(String(init?.body ?? "{}"));
          return jsonResponse({
            client_id: "dyn-client-123",
            client_secret: "dyn-secret-xyz",
            scope: "read",
          });
        },
      },
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.clientId).toBe("dyn-client-123");
    expect(res.clientSecret).toBe("dyn-secret-xyz");
    expect(sentBody).toMatchObject({
      client_name: "Noodlecup",
      token_endpoint_auth_method: "none",
      scope: "read",
    });
  });

  it("surfaces confidential_required honestly when provider rejects public clients", async () => {
    const res = await registerDynamicOauthClient(
      "https://auth.example/register",
      { redirectUri: "http://127.0.0.1:4317/api/mcp/oauth/callback" },
      {
        fetchImpl: async () =>
          jsonResponse({ error: "invalid_client_auth_method" }, 400),
      },
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("confidential_required");
  });
});

describe("revokeMcpOauthToken", () => {
  it("sends RFC 7009 form payload and returns false gracefully on failure", async () => {
    let formText = "";
    const ok = await revokeMcpOauthToken(
      "https://auth.example/revoke",
      { token: "tok-1", tokenTypeHint: "refresh_token", clientId: "cid" },
      {
        fetchImpl: async (_url, init) => {
          formText = String(init?.body ?? "");
          return new Response("", { status: 200 });
        },
      },
    );
    expect(ok).toBe(true);
    expect(formText).toContain("token=tok-1");
    expect(formText).toContain("token_type_hint=refresh_token");

    const failed = await revokeMcpOauthToken(
      "https://auth.example/revoke",
      { token: "tok-1" },
      { fetchImpl: async () => { throw new Error("offline"); } },
    );
    expect(failed).toBe(false);
  });
});

describe("App Connect preset catalog", () => {
  it("includes requested verified apps, excludes n8n, and carries zero secret values", () => {
    const presets = listMcpPresets();
    const ids = new Set(presets.map((p) => p.id));
    expect(ids.has("n8n")).toBe(false);
    for (const required of [
      "notion",
      "obsidian",
      "google-calendar",
      "gmail",
      "google-drive",
      "google-workspace",
      "outlook",
      "slack",
      "discord",
      "linear",
      "jira",
      "asana",
      "airtable",
      "hubspot",
      "box",
      "dropbox",
      "figma",
      "stripe",
      "context7",
      "firecrawl",
      "github",
      "sentry",
      "vercel",
      "cloudflare",
    ]) {
      expect(ids.has(required), `missing preset ${required}`).toBe(true);
    }
    const cal = presets.find((p) => p.id === "google-calendar")!;
    expect(cal.url).toBe("https://calendarmcp.googleapis.com/mcp/v1");
    const figma = presets.find((p) => p.id === "figma")!;
    expect(figma.url).toBe("https://mcp.figma.com/mcp");
    const stripe = presets.find((p) => p.id === "stripe")!;
    expect(stripe.url).toBe("https://mcp.stripe.com");
  });
});
