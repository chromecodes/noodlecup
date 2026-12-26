import type { Repositories } from "@noodlecup/db";
import type { ApiRequestRecord, RunApiRequestInput } from "@noodlecup/domain";
import type { SecretStore } from "../secrets/store.js";
import {
  executeSafeHttpRequest,
  isSensitiveHeaderName,
  type SafeHttpRequestResult,
} from "./http-request.js";

export class ApiRequestError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiRequestError";
  }
}

export interface ApiRequestRunnerOptions {
  repos: Repositories;
  secretStore?: SecretStore;
}

export interface ApiRequestRunResult {
  ok: boolean;
  request: ApiRequestRecord;
  response: SafeHttpRequestResult;
}

/**
 * Executes saved API requests through the same SSRF/allowlist-safe HTTP
 * pipeline as `http_request` (SecretStore header refs only, no echoing raw
 * values), and records `lastStatus` + `lastLatencyMs` on the request row.
 */
export class ApiRequestRunner {
  private readonly repos: Repositories;
  private readonly secretStore: SecretStore | undefined;

  constructor(opts: ApiRequestRunnerOptions) {
    this.repos = opts.repos;
    this.secretStore = opts.secretStore;
  }

  async run(requestId: string, input: RunApiRequestInput = {}): Promise<ApiRequestRunResult> {
    const request = this.repos.apiRequests.get(requestId);
    if (!request) {
      throw new ApiRequestError(404, "request_not_found", "API request not found");
    }
    const headers: Record<string, string> = {};
    const headerSecretRefs: Record<string, string> = {};
    for (const header of request.headers) {
      if (header.secretRef) {
        if (isSensitiveHeaderName(header.name) && header.value !== undefined && header.value.length > 0) {
          throw new ApiRequestError(
            400,
            "secret_ref_required",
            `sensitive header ${header.name} must use secretRef instead of an inline value`,
          );
        }
        headerSecretRefs[header.name] = header.secretRef;
        continue;
      }
      if (isSensitiveHeaderName(header.name)) {
        if (header.value !== undefined && header.value.length > 0) {
          throw new ApiRequestError(
            400,
            "secret_ref_required",
            `sensitive header ${header.name} must use secretRef instead of an inline value`,
          );
        }
        continue;
      }
      if (header.value !== undefined) headers[header.name] = header.value;
    }

    if (Object.keys(headerSecretRefs).length > 0 && !this.secretStore) {
      throw new ApiRequestError(400, "secret_store_unavailable", "SecretStore is not available for header secretRefs");
    }

    let response: SafeHttpRequestResult;
    try {
      response = await executeSafeHttpRequest({
        url: request.url,
        method: request.method,
        headers,
        headerSecretRefs,
        ...(request.body !== null && request.method !== "GET" && request.method !== "HEAD"
          ? { body: request.body }
          : {}),
        ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
        ...(input.allowRemote !== undefined ? { allowRemote: input.allowRemote } : {}),
        ...(this.secretStore ? { secretStore: this.secretStore } : {}),
      });
    } catch (e) {
      if (e instanceof ApiRequestError) throw e;
      const message = e instanceof Error ? e.message : String(e);
      if (/secret not found/i.test(message) || /SecretStore/.test(message)) {
        throw new ApiRequestError(400, "secret_not_found", message);
      }
      if (
        /protocol|loopback|allowedOrigins|origin|Invalid URL|redirect|http_request defaults/i.test(message)
      ) {
        throw new ApiRequestError(400, "invalid_target", message);
      }
      throw new ApiRequestError(502, "request_failed", message);
    }

    const updated =
      this.repos.apiRequests.recordRun(request.id, {
        status: response.status,
        latencyMs: response.latencyMs,
      }) ?? { ...request, lastStatus: response.status, lastLatencyMs: response.latencyMs };
    return { ok: response.ok, request: updated, response };
  }
}
