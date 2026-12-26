import {
  RunTestKindInputSchema,
  type RunTestKindInput,
  type TestRunKind,
  type TestRunRecord,
  type TestRunStatus,
} from "@noodlecup/domain";
import type { BrowserPerfMetrics } from "@noodlecup/browser";
import type { Repositories } from "@noodlecup/db";
import type { BrowserService } from "./browser-service.js";
import { DEFAULT_BROWSER_SESSION, normalizeSessionKey } from "./browser-service.js";
import { parseCheckErrors } from "./check-output.js";
import {
  isAllowedHttpTarget,
  executeSafeHttpRequest,
} from "./http-request.js";
import { runSpawnCapture, spawnMissingCli } from "./spawn-capture.js";
import type { TestRunCreateInput } from "@noodlecup/db";

export class TestRunError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "TestRunError";
  }
}

export interface TestRunServiceOptions {
  repos: Repositories;
  /** Live browser service (optional; runs report honest `skipped` without it). */
  browserService?: BrowserService;
  /** Injectable spawn runner for `checks` (tests). */
  runSpawn?: typeof runSpawnCapture;
  /** Fallback working directory when no project/thread is supplied. */
  defaultCwd?: string;
  now?: () => number;
}

interface ExecutedRun {
  status: TestRunStatus;
  summary: Record<string, unknown>;
  artifactIds?: string[];
}

const CHECK_KINDS = new Set(["build", "typecheck", "test", "lint"]);
const MAX_SUMMARY_ISSUES = 50;
const MAX_SUMMARY_TEXT = 500;
const MAX_SUMMARY_RESULT_CHARS = 4_000;

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

function errorMessage(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).slice(0, MAX_SUMMARY_TEXT);
}

/** Classify browser/driver errors: gated/unsupported -> honest skipped, else failed. */
function classifyBrowserError(err: unknown): {
  skipped: boolean;
  reason: string;
  error: string;
} {
  const message = errorMessage(err);
  const lower = message.toLowerCase();
  if (lower.includes("gated")) {
    return { skipped: true, reason: "gated", error: message };
  }
  if (
    /not supported|unsupported|not available|unavailable|no active|not open|not connected|no tab|no browser/.test(lower)
  ) {
    return { skipped: true, reason: "browser_unavailable", error: message };
  }
  return { skipped: false, reason: "failed", error: message };
}

function boundJson(value: unknown, maxChars = MAX_SUMMARY_RESULT_CHARS): unknown {
  try {
    const text = JSON.stringify(value);
    if (typeof text !== "string") return null;
    if (text.length <= maxChars) return value;
    return { truncated: true, preview: text.slice(0, maxChars) };
  } catch {
    return null;
  }
}

/**
 * Executes Agentic Testing runs (`RunTestKindInput`) against the browser
 * service / `pnpm` / a safe HTTP fetch and persists the outcome into
 * `test_runs`. Missing capabilities are recorded honestly as `skipped` (or
 * `failed` for real runtime errors) — never fabricated as passed.
 */
export class TestRunService {
  private readonly repos: Repositories;
  private readonly browserService: BrowserService | undefined;
  private readonly runSpawnFn: typeof runSpawnCapture;
  private readonly defaultCwd: string | undefined;
  private readonly now: () => number;

  constructor(opts: TestRunServiceOptions) {
    this.repos = opts.repos;
    this.browserService = opts.browserService;
    this.runSpawnFn = opts.runSpawn ?? runSpawnCapture;
    this.defaultCwd = opts.defaultCwd;
    this.now = opts.now ?? (() => Date.now());
  }

  /** Persist a pre-computed run (used by MCP tools that execute on their own). */
  record(input: TestRunCreateInput): TestRunRecord {
    return this.repos.testRuns.create(input);
  }

  list(filter: { projectId?: string; kind?: TestRunKind; threadId?: string; limit?: number } = {}): TestRunRecord[] {
    return this.repos.testRuns.list(filter);
  }

  private sessionFor(input: RunTestKindInput): string {
    return input.session ? normalizeSessionKey(input.session) : DEFAULT_BROWSER_SESSION;
  }

  private resolveChecksCwd(input: RunTestKindInput): string {
    if (input.projectId) {
      const project = this.repos.projects.get(input.projectId);
      if (!project) throw new TestRunError(404, "project_not_found", "project not found");
      return project.rootPath;
    }
    if (input.threadId) {
      const thread = this.repos.threads.get(input.threadId);
      if (!thread) throw new TestRunError(404, "thread_not_found", "thread not found");
      if (thread.projectId) {
        const project = this.repos.projects.get(thread.projectId);
        if (project) return project.rootPath;
      }
      return this.defaultCwd ?? process.cwd();
    }
    return this.defaultCwd ?? process.cwd();
  }

  private async openUrlIfGiven(
    session: string,
    url: string | undefined,
  ): Promise<void> {
    if (!url || !this.browserService) return;
    await this.browserService.open(session, url);
  }

  private async executePreviewVerify(input: RunTestKindInput): Promise<ExecutedRun> {
    if (!this.browserService) {
      return { status: "skipped", summary: { skipped: true, reason: "browser_unavailable" } };
    }
    const session = this.sessionFor(input);
    try {
      const report = await this.browserService.previewVerify(session, {
        ...(input.url ? { url: input.url } : {}),
      });
      const captures = report.captures ?? [];
      const captureErrors = captures.filter((c) => Boolean(c.error)).length;
      const overflowCount = captures.filter((c) => c.overflow).length;
      const consoleErrors = report.consoleErrors ?? [];
      const networkErrors = report.networkErrors ?? [];
      const passed =
        captures.length > 0 &&
        captureErrors === 0 &&
        overflowCount === 0 &&
        consoleErrors.length === 0 &&
        networkErrors.length === 0;
      return {
        status: passed ? "passed" : "failed",
        summary: {
          url: report.url,
          title: report.title,
          captureCount: captures.length,
          overflowCount,
          captureErrorCount: captureErrors,
          consoleErrorCount: consoleErrors.length,
          networkErrorCount: networkErrors.length,
          captures: captures.slice(0, 8).map((c) => ({
            viewport: c.viewport,
            theme: c.theme,
            width: c.width,
            height: c.height,
            overflow: c.overflow,
            overflowPx: c.overflowPx,
            ...(c.error ? { error: c.error.slice(0, 200) } : {}),
          })),
        },
      };
    } catch (err) {
      const info = classifyBrowserError(err);
      return {
        status: info.skipped ? "skipped" : "failed",
        summary: { skipped: info.skipped, reason: info.reason, error: info.error },
      };
    }
  }

  private async executeA11y(input: RunTestKindInput): Promise<ExecutedRun> {
    if (!this.browserService) {
      return { status: "skipped", summary: { skipped: true, reason: "browser_unavailable" } };
    }
    const session = this.sessionFor(input);
    try {
      await this.openUrlIfGiven(session, input.url);
      const report = await this.browserService.a11yAudit(session, {});
      const issues = report.issues ?? [];
      return {
        status: report.errorCount === 0 ? "passed" : "failed",
        summary: {
          url: report.url,
          viewport: report.viewport,
          errorCount: report.errorCount,
          warningCount: report.warningCount,
          issueCount: issues.length,
          issues: issues.slice(0, MAX_SUMMARY_ISSUES),
        },
      };
    } catch (err) {
      const info = classifyBrowserError(err);
      return {
        status: info.skipped ? "skipped" : "failed",
        summary: { skipped: info.skipped, reason: info.reason, error: info.error },
      };
    }
  }

  private async executePerf(input: RunTestKindInput): Promise<ExecutedRun> {
    if (!this.browserService) {
      return { status: "skipped", summary: { skipped: true, reason: "browser_unavailable" } };
    }
    const session = this.sessionFor(input);
    try {
      await this.openUrlIfGiven(session, input.url);
      const metrics: BrowserPerfMetrics = await this.browserService.perfMetrics(session, {});
      if (!metrics.supported) {
        return {
          status: "skipped",
          summary: {
            skipped: true,
            reason: metrics.error ? "unsupported" : "unsupported",
            metrics,
          },
        };
      }
      return {
        status: "passed",
        summary: { ...metrics },
      };
    } catch (err) {
      const info = classifyBrowserError(err);
      return {
        status: info.skipped ? "skipped" : "failed",
        summary: { skipped: info.skipped, reason: info.reason, error: info.error },
      };
    }
  }

  private async executePlaywright(input: RunTestKindInput): Promise<ExecutedRun> {
    const script = typeof input.script === "string" ? input.script : "";
    if (!script.trim()) {
      throw new TestRunError(400, "script_required", 'kind "playwright" requires a non-empty "script"');
    }
    if (!this.browserService) {
      return { status: "skipped", summary: { skipped: true, reason: "browser_unavailable" } };
    }
    const session = this.sessionFor(input);
    try {
      await this.openUrlIfGiven(session, input.url);
      const result = await this.browserService.runPlaywright(session, script);
      return {
        status: "passed",
        summary: { ran: true, result: boundJson(result) },
      };
    } catch (err) {
      const info = classifyBrowserError(err);
      return {
        status: info.skipped ? "skipped" : "failed",
        summary: { skipped: info.skipped, reason: info.reason, error: info.error },
      };
    }
  }

  private async executeChecks(input: RunTestKindInput): Promise<ExecutedRun> {
    const check = String(input.check ?? "").trim().toLowerCase();
    if (!CHECK_KINDS.has(check)) {
      throw new TestRunError(
        400,
        "invalid_check",
        'kind "checks" requires "check" to be one of "build", "typecheck", "test", "lint"',
      );
    }
    const cwd = this.resolveChecksCwd(input);
    const timeoutMs = clampInt(input.timeoutMs, 1_000, 300_000, 120_000);
    const res = await this.runSpawnFn("pnpm", ["run", check], { cwd, timeoutMs });
    if (spawnMissingCli("pnpm", res)) {
      return {
        status: "skipped",
        summary: {
          skipped: true,
          reason: "pnpm_not_installed",
          check,
          error: "pnpm CLI not installed",
        },
      };
    }
    const combined = `${res.stdout}\n${res.stderr}`;
    const errors = parseCheckErrors(combined);
    const passed = !res.timedOut && res.code === 0;
    return {
      status: passed ? "passed" : "failed",
      summary: {
        check,
        cwd,
        exitCode: res.code,
        timedOut: res.timedOut,
        errorCount: errors.length,
        errors,
        durationMs: res.durationMs,
      },
    };
  }

  private async executeDeploySmoke(input: RunTestKindInput): Promise<ExecutedRun> {
    const rawUrl = typeof input.url === "string" ? input.url.trim() : "";
    if (!rawUrl) {
      throw new TestRunError(400, "url_required", 'kind "deploy_smoke" requires "url"');
    }
    const allowRemote = input.allowRemote === true;
    let target: URL;
    try {
      target = isAllowedHttpTarget(rawUrl, allowRemote);
    } catch (err) {
      throw new TestRunError(400, "invalid_url", errorMessage(err));
    }
    const timeoutMs = clampInt(input.timeoutMs, 500, 60_000, 10_000);
    let res;
    try {
      res = await executeSafeHttpRequest({
        url: target.toString(),
        method: "GET",
        timeoutMs,
        allowRemote,
        maxOutputChars: 64_000,
      });
    } catch (err) {
      return {
        status: "failed",
        summary: {
          url: target.toString(),
          ok: false,
          error: errorMessage(err),
        },
      };
    }
    const html = res.body;
    const nonEmptyBody = html.trim().length > 0;
    const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
    const title = titleMatch ? titleMatch[1]!.trim().slice(0, 200) : null;
    let ok = res.status === 200 && nonEmptyBody;
    const summary: Record<string, unknown> = {
      url: res.url,
      status: res.status,
      ok,
      latencyMs: res.latencyMs,
      nonEmptyBody,
      contentLength: html.length,
      title,
    };
    if (input.checkBrowser === true) {
      if (!this.browserService) {
        summary.browserCheck = "skipped";
        summary.browserError = "browser service unavailable";
      } else {
        const session = this.sessionFor(input);
        try {
          const check = await this.browserService.checkPage(session, res.url);
          const browserOk = check.ok;
          summary.browserCheck = browserOk ? "passed" : "failed";
          summary.browserErrorCount = check.consoleErrors.length + check.networkErrors.length;
          summary.rootMounted = check.rootMounted;
          summary.nodeCount = check.nodeCount;
          summary.browserErrors = [
            ...check.consoleErrors.slice(0, 25).map((e) => `console: ${e.text}`.slice(0, 240)),
            ...check.networkErrors.slice(0, 25).map((e) => `network: ${e.method} ${e.url} (${e.status})`.slice(0, 240)),
          ];
          if (!browserOk) ok = false;
        } catch (err) {
          const info = classifyBrowserError(err);
          summary.browserCheck = info.skipped ? "skipped" : "failed";
          summary.browserErrors = [info.error];
          if (!info.skipped) ok = false;
        }
      }
      summary.ok = ok;
    }
    return {
      status: ok ? "passed" : "failed",
      summary,
    };
  }

  /**
   * Validate + execute one run kind, persisting the record into `test_runs`.
   * Input validation/resource errors throw `TestRunError` (HTTP 400/404);
   * runtime check failures are recorded as `failed` runs.
   */
  async run(rawInput: RunTestKindInput): Promise<TestRunRecord> {
    const parsed = RunTestKindInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      const message = parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`)
        .join("; ");
      throw new TestRunError(400, "invalid_input", message);
    }
    const input = parsed.data;
    const started = Date.now();
    let executed: ExecutedRun;
    switch (input.kind) {
      case "preview_verify":
        executed = await this.executePreviewVerify(input);
        break;
      case "a11y":
        executed = await this.executeA11y(input);
        break;
      case "perf":
        executed = await this.executePerf(input);
        break;
      case "playwright":
        executed = await this.executePlaywright(input);
        break;
      case "checks":
        executed = await this.executeChecks(input);
        break;
      case "deploy_smoke":
        executed = await this.executeDeploySmoke(input);
        break;
      default:
        throw new TestRunError(400, "invalid_kind", `unsupported test run kind: ${String(input.kind)}`);
    }
    const durationMs = Math.max(0, Date.now() - started);
    return this.repos.testRuns.create({
      projectId: input.projectId ?? null,
      threadId: input.threadId ?? null,
      kind: input.kind,
      status: executed.status,
      summary: executed.summary,
      artifactIds: executed.artifactIds ?? [],
      durationMs,
      createdAt: this.now(),
    });
  }
}
