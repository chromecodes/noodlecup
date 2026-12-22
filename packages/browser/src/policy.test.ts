import { describe, expect, it } from "vitest";
import {
  BrowserPolicyError,
  TOOL_RISK_TABLE,
  assertUrlAllowed,
  assessInteraction,
  assessToolCall,
  classifyToolRisk,
  detectTakeoverGate,
  evaluateHostSecurity,
  evaluateUrl,
  isDomainAllowed,
  isIpAddress,
  matchDomain,
  normalizeHost,
} from "./policy.js";
import { TOOL_NAMES } from "./mcp-server.js";

describe("policy URL and SSRF guard", () => {
  it("allows public http(s) URLs", () => {
    const decision = evaluateUrl("https://example.com/path?q=1#frag");
    expect(decision.allowed).toBe(true);
    if (decision.allowed) expect(decision.url.hostname).toBe("example.com");
  });

  it("blocks non-http(s) schemes", () => {
    for (const url of [
      "file:///etc/passwd",
      "javascript:alert(1)",
      "data:text/html,<h1>hi</h1>",
      "chrome://settings",
      "ftp://example.com/file",
    ]) {
      const decision = evaluateUrl(url);
      expect(decision.allowed).toBe(false);
      if (!decision.allowed) expect(decision.code).toBe("blocked_scheme");
    }
  });

  it("rejects malformed URLs and missing hostnames", () => {
    const bad = evaluateUrl("not a url");
    expect(bad).toMatchObject({ allowed: false, code: "invalid_url" });
    for (const raw of ["http://", "http://?x=1", "https://", "http://[::1"]) {
      expect(evaluateUrl(raw)).toMatchObject({ allowed: false, code: "invalid_url" });
    }
  });

  it("blocks loopback addresses by default and permits them only when opted in", () => {
    for (const url of [
      "http://localhost:3000/",
      "http://foo.localhost/",
      "http://127.0.0.1/",
      "http://127.5.5.5/",
      "http://[::1]/",
      "http://[::ffff:127.0.0.1]/",
    ]) {
      expect(evaluateUrl(url)).toMatchObject({ allowed: false, code: "blocked_loopback" });
      expect(evaluateUrl(url, { allowLoopback: true }).allowed).toBe(true);
    }
  });

  it("blocks private network addresses by default and permits them only when opted in", () => {
    for (const url of [
      "http://10.0.0.5/",
      "http://172.16.0.1/",
      "http://172.31.255.254/",
      "http://192.168.1.10/",
      "http://100.64.0.1/",
      "http://[fd00::1]/",
      "http://[fc00::1]/",
    ]) {
      expect(evaluateUrl(url)).toMatchObject({ allowed: false, code: "blocked_private" });
      expect(evaluateUrl(url, { allowPrivateNetworks: true }).allowed).toBe(true);
    }
    // 172.32.x.x is public, not private.
    expect(evaluateUrl("http://172.32.0.1/").allowed).toBe(true);
  });

  it("always blocks cloud metadata endpoints even with loopback/private opt-ins", () => {
    for (const url of [
      "http://169.254.169.254/latest/meta-data/",
      "http://169.254.170.2/",
      "http://metadata.google.internal/computeMetadata/v1/",
      "http://metadata.goog/",
      "http://100.100.100.200/",
      "http://[fd00:ec2::254]/",
      "http://[::ffff:169.254.169.254]/",
    ]) {
      const decision = evaluateUrl(url, { allowLoopback: true, allowPrivateNetworks: true });
      expect(decision.allowed).toBe(false);
      if (!decision.allowed) expect(decision.code).toBe("blocked_ssrf");
    }
  });

  it("blocks IPv6 link-local, multicast, unspecified and IPv4 reserved/multicast ranges", () => {
    for (const host of ["fe80::1", "ff02::1", "::", "0.0.0.0", "224.0.0.1", "240.0.0.1"]) {
      expect(evaluateHostSecurity(host, { allowLoopback: true, allowPrivateNetworks: true })).toMatchObject({
        allowed: false,
        code: "blocked_ssrf",
      });
    }
  });

  it("normalizes hostnames and identifies IP literals", () => {
    expect(normalizeHost("  [EXAMPLE.com.] ")).toBe("example.com");
    expect(isIpAddress("127.0.0.1")).toBe(true);
    expect(isIpAddress("::1")).toBe(true);
    expect(isIpAddress("example.com")).toBe(false);
    expect(evaluateHostSecurity("")).toMatchObject({ allowed: false, code: "invalid_url" });
  });

  it("matches domains exact/subdomain patterns and denies take precedence", () => {
    expect(matchDomain("example.com", "example.com")).toBe(true);
    expect(matchDomain("docs.example.com", "example.com")).toBe(true);
    expect(matchDomain("notexample.com", "example.com")).toBe(false);
    expect(matchDomain("sub.example.com", "*.example.com")).toBe(true);
    expect(matchDomain("example.com", "*.example.com")).toBe(true);
    expect(matchDomain("example.com", "*.other.com")).toBe(false);
    expect(matchDomain("example.com", "")).toBe(false);
    expect(matchDomain("anything.test", "*")).toBe(true);

    const policy = { allowedDomains: ["example.com", "docs.test"], deniedDomains: ["secrets.example.com"] };
    expect(isDomainAllowed("api.example.com", policy)).toBe(true);
    expect(isDomainAllowed("example.org", policy)).toBe(false);
    expect(isDomainAllowed("secrets.example.com", policy)).toBe(false);
    expect(isDomainAllowed("anything.test", {})).toBe(true);
  });

  it("evaluateUrl enforces domain allow and deny lists", () => {
    const policy = { allowedDomains: ["example.com"], deniedDomains: ["blocked.example.com"] };
    expect(evaluateUrl("https://docs.example.com/x", policy).allowed).toBe(true);
    expect(evaluateUrl("https://other.org/x", policy)).toMatchObject({ allowed: false, code: "blocked_domain" });
    expect(evaluateUrl("https://blocked.example.com/x", policy)).toMatchObject({ allowed: false, code: "blocked_domain" });
  });

  it("assertUrlAllowed returns URL or throws a typed BrowserPolicyError", () => {
    expect(assertUrlAllowed("https://example.com/").hostname).toBe("example.com");
    try {
      assertUrlAllowed("file:///etc/passwd");
      throw new Error("expected throw");
    } catch (error) {
      expect(error).toBeInstanceOf(BrowserPolicyError);
      expect((error as BrowserPolicyError).code).toBe("blocked_scheme");
    }
  });
});

describe("policy risk classification and actions", () => {
  it("classifies every exposed MCP tool and defaults unknown tools to eval", () => {
    expect(TOOL_RISK_TABLE.browser_click).toBe("interact");
    expect(TOOL_RISK_TABLE.browser_eval_js).toBe("eval");
    expect(TOOL_RISK_TABLE.web_search).toBe("read");
    for (const name of TOOL_NAMES) expect(TOOL_RISK_TABLE[name]).toBeDefined();
    expect(classifyToolRisk("browser_click")).toBe("interact");
    expect(classifyToolRisk("totally_unknown")).toBe("eval");
  });

  it("flags payment, delete and auth-submit interaction heuristics", () => {
    expect(assessInteraction({ text: "Pay now $42" }).reasons).toContain("payment");
    expect(assessInteraction({ text: "Delete account permanently" }).reasons).toContain("delete");
    expect(assessInteraction({ text: "Sign in to continue" }).reasons).toContain("auth_submit");
    expect(assessInteraction({ tool: "browser_type", submit: true, text: "my-password" }).reasons).toContain("auth_submit");
    const clean = assessInteraction({ text: "Read more about cats" });
    expect(clean).toEqual({ confirmRequired: false, reasons: [] });
  });

  it("assessToolCall blocks bad URLs and gates eval JS", () => {
    const blockedUrl = assessToolCall("browser_open", { url: "http://169.254.169.254/" }, {});
    expect(blockedUrl).toMatchObject({ allowed: false, error: "blocked_url", code: "blocked_ssrf", risk: "read" });

    const evalAuto = assessToolCall("browser_eval_js", { expression: "1+1" }, {});
    expect(evalAuto).toMatchObject({ allowed: false, error: "eval_requires_permission", risk: "eval" });

    expect(assessToolCall("browser_eval_js", { expression: "1+1" }, { allowEvalJs: true }).allowed).toBe(true);
    expect(assessToolCall("browser_eval_js", { expression: "1+1" }, { permissionMode: "full" }).allowed).toBe(true);
  });

  it("assessToolCall prompts for interact tools in prompt mode and flags risky auto actions", () => {
    const promptClick = assessToolCall("browser_click", { ref: "e1" }, { permissionMode: "prompt" });
    expect(promptClick).toMatchObject({ allowed: true, risk: "interact", requiresConfirmation: true, confirmRequired: false });

    const autoClick = assessToolCall("browser_click", { ref: "e1" }, { permissionMode: "auto" });
    expect(autoClick).toMatchObject({ allowed: true, risk: "interact", requiresConfirmation: false, confirmRequired: false });

    const autoDelete = assessToolCall("browser_click", { ref: "Delete account" }, { permissionMode: "auto" });
    expect(autoDelete).toMatchObject({ allowed: true, confirmRequired: true });
    expect(autoDelete.reasons).toContain("delete");

    const read = assessToolCall("browser_tabs_list", {}, { permissionMode: "prompt" });
    expect(read).toMatchObject({ allowed: true, risk: "read", requiresConfirmation: false });
  });
});

describe("takeover gate detection", () => {
  it("detects CAPTCHA, 2FA and login walls without false positives", () => {
    expect(detectTakeoverGate({ title: "Just a moment...", text: "Verify you are human" })).toBe("captcha");
    expect(detectTakeoverGate({ text: "Enter the verification code from your authenticator" })).toBe("2fa");
    expect(detectTakeoverGate({ title: "Sign in to your account" })).toBe("login");
    expect(detectTakeoverGate({ url: "https://example.com/article", title: "Cats", text: "Meow" })).toBeNull();
    expect(detectTakeoverGate({})).toBeNull();
  });
});
