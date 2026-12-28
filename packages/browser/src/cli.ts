#!/usr/bin/env node
import { hasInternalMcpBridgeEnv, serveStdioViaBridge } from "@noodlecup/domain";
import { BrowserMcpServer, MCP_SERVER_VERSION } from "./mcp-server.js";
import type { BrowserPolicy } from "./types.js";

interface CliOptions {
  profile?: string;
  headless?: boolean;
  policy: BrowserPolicy;
  help: boolean;
  version: boolean;
}

const HELP = `noodlecup-browser ${MCP_SERVER_VERSION} — stdio MCP server for web search/fetch + isolated Chromium automation

Usage: noodlecup-browser [options]

Options:
  --profile <key>            Isolated browser profile key (default: "default" or NOODLECUP_BROWSER_SESSION)
  --headed                   Launch a visible (non-headless) browser window
  --permission-mode <mode>   prompt | auto | full (default: auto)
  --allow-domain <domain>    Allow only this domain (repeatable; subdomains included)
  --deny-domain <domain>     Always block this domain (repeatable)
  --allow-loopback           Permit localhost / loopback targets (metadata IPs stay blocked)
  --allow-private            Permit RFC1918/ULA private network targets (metadata IPs stay blocked)
  --allow-eval               Permit browser_eval_js
  --help                     Show this help
  --version                  Print version
`;

export function parseCliArgs(argv: string[]): CliOptions {
  const options: CliOptions = { policy: {}, headless: true, help: false, version: false };
  const allowed = options.policy.allowedDomains ?? [];
  const denied = options.policy.deniedDomains ?? [];

  const nextValue = (flag: string, index: number): string => {
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--")) {
      throw new Error(`Missing value for ${flag}`);
    }
    return value;
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    switch (arg) {
      case "--help":
      case "-h":
        options.help = true;
        break;
      case "--version":
      case "-v":
        options.version = true;
        break;
      case "--profile": {
        const value = nextValue(arg, i);
        options.profile = value.trim();
        i += 1;
        break;
      }
      case "--headed":
        options.headless = false;
        break;
      case "--headless":
        options.headless = true;
        break;
      case "--permission-mode": {
        const value = nextValue(arg, i);
        if (value !== "prompt" && value !== "auto" && value !== "full") {
          throw new Error(`Invalid --permission-mode: ${value} (expected prompt | auto | full)`);
        }
        options.policy.permissionMode = value;
        i += 1;
        break;
      }
      case "--allow-domain":
        allowed.push(nextValue(arg, i));
        i += 1;
        break;
      case "--deny-domain":
        denied.push(nextValue(arg, i));
        i += 1;
        break;
      case "--allow-loopback":
        options.policy.allowLoopback = true;
        break;
      case "--allow-private":
        options.policy.allowPrivateNetworks = true;
        break;
      case "--allow-eval":
        options.policy.allowEvalJs = true;
        break;
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (allowed.length > 0) options.policy.allowedDomains = allowed;
  if (denied.length > 0) options.policy.deniedDomains = denied;
  return options;
}

async function main(): Promise<void> {
  let parsed: CliOptions;
  try {
    parsed = parseCliArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n\n${HELP}`);
    process.exitCode = 2;
    return;
  }
  if (parsed.help) {
    process.stdout.write(HELP);
    return;
  }
  if (parsed.version) {
    process.stdout.write(`${MCP_SERVER_VERSION}\n`);
    return;
  }
  if (hasInternalMcpBridgeEnv(process.env)) {
    const browserSession = parsed.profile ?? process.env.NOODLECUP_BROWSER_SESSION?.trim();
    await serveStdioViaBridge({
      server: "browser",
      env: process.env,
      context: browserSession ? { browserSession } : {},
    });
    return;
  }
  const server = new BrowserMcpServer({
    policy: parsed.policy,
    ...(parsed.profile ? { sessionKey: parsed.profile } : {}),
    driverOptions: { headless: parsed.headless },
  });
  const shutdown = () => {
    void server.close().finally(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  await server.run(process.stdin, process.stdout);
}

void main();
