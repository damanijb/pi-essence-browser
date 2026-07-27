import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES, truncateHead } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

const CONFIG_PATH = join(process.env.HOME ?? ".", ".pi", "agent", "essence.json");
const DEFAULTS = {
  active: (process.env.ESSENCE_MODE === "local" ? "local" : "remote") as "local" | "remote",
  endpoints: {
    local: process.env.ESSENCE_LOCAL_URL ?? "http://localhost:8080",
    remote: process.env.ESSENCE_REMOTE_URL ?? "http://samaritan:8081",
  },
};

type Mode = "local" | "remote";
type EssenceConfig = { active: Mode; endpoints: Record<Mode, string> };

function normalizeUrl(value: string): string {
  const url = new URL(value.trim());
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Essence endpoint must use http:// or https://");
  }
  if (url.username || url.password) throw new Error("Essence endpoint must not contain credentials");
  url.pathname = url.pathname.replace(/\/+$/, "");
  if (url.pathname === "/") url.pathname = "";
  url.search = "";
  url.hash = "";
  return url.toString().replace(/\/$/, "");
}

function parseConfig(value: unknown): EssenceConfig {
  const candidate = value as Partial<EssenceConfig> | null;
  const active: Mode = candidate?.active === "local" ? "local" : DEFAULTS.active;
  const endpoints = candidate?.endpoints ?? {};
  return {
    active,
    endpoints: {
      local: normalizeUrl(typeof endpoints.local === "string" ? endpoints.local : DEFAULTS.endpoints.local),
      remote: normalizeUrl(typeof endpoints.remote === "string" ? endpoints.remote : DEFAULTS.endpoints.remote),
    },
  };
}

async function loadConfig(): Promise<EssenceConfig> {
  try {
    return parseConfig(JSON.parse(await readFile(CONFIG_PATH, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return parseConfig(DEFAULTS);
    throw new Error(`Could not load ${CONFIG_PATH}: ${(error as Error).message}`);
  }
}

async function saveConfig(config: EssenceConfig): Promise<void> {
  await mkdir(dirname(CONFIG_PATH), { recursive: true });
  const tempPath = `${CONFIG_PATH}.${process.pid}.tmp`;
  await writeFile(tempPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  await rename(tempPath, CONFIG_PATH);
}

function endpointFor(config: EssenceConfig): string {
  return config.endpoints[config.active];
}

function formatOutput(value: unknown): string {
  const output = JSON.stringify(value, null, 2);
  const truncated = truncateHead(output, { maxLines: DEFAULT_MAX_LINES, maxBytes: DEFAULT_MAX_BYTES });
  return truncated.truncated
    ? `${truncated.content}\n\n[Output truncated: ${truncated.outputLines} of ${truncated.totalLines} lines.]`
    : truncated.content;
}

async function request(
  config: EssenceConfig,
  path: string,
  body: Record<string, unknown> | undefined,
  signal?: AbortSignal,
): Promise<unknown> {
  const response = await fetch(`${endpointFor(config)}${path}`, {
    method: body ? "POST" : "GET",
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal,
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`Essence returned HTTP ${response.status}: ${text.slice(0, 1000)}`);
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function notify(ctx: { hasUI: boolean; ui: { notify: (message: string, level: "info" | "warning" | "error") => void } }, message: string, level: "info" | "warning" | "error" = "info"): void {
  if (ctx.hasUI) ctx.ui.notify(message, level);
  else console.log(message);
}

export default function (pi: ExtensionAPI) {
  pi.registerCommand("essence", {
    description: "Configure or inspect Essence: /essence [status|use <local|remote>|config <local|remote> [URL]]",
    handler: async (args, ctx) => {
      const [command = "status", modeArg, ...urlParts] = args.trim().split(/\s+/).filter(Boolean);
      const config = await loadConfig();

      if (command === "status") {
        let health = "unreachable";
        try {
          await request(config, "/health", undefined);
          health = "healthy";
        } catch (error) {
          health = `unreachable (${(error as Error).message})`;
        }
        notify(ctx, `Essence ${config.active}: ${endpointFor(config)} — ${health}`,
          health === "healthy" ? "info" : "warning");
        return;
      }

      if (command === "use" && (modeArg === "local" || modeArg === "remote")) {
        config.active = modeArg;
        await saveConfig(config);
        notify(ctx, `Essence active endpoint: ${config.active} (${endpointFor(config)})`);
        return;
      }

      if (command === "config" && (modeArg === "local" || modeArg === "remote")) {
        if (urlParts.length > 0) config.endpoints[modeArg] = normalizeUrl(urlParts.join(" "));
        config.active = modeArg;
        await saveConfig(config);
        notify(ctx, `Essence ${modeArg} endpoint: ${config.endpoints[modeArg]} (now active)`);
        return;
      }

      notify(ctx, "Usage: /essence status | /essence use <local|remote> | /essence config <local|remote> [http://host:port]", "warning");
    },
  });

  pi.registerTool({
    name: "essence_search",
    label: "Essence Search",
    description: "Search the web through the active Essence endpoint. Essence search uses DuckDuckGo and can optionally scrape result pages.",
    promptSnippet: "Search the web through the active Essence endpoint",
    promptGuidelines: ["Use essence_search for web search when Essence retrieval is preferred or requested."],
    parameters: Type.Object({
      query: Type.String({ description: "Web search query" }),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 25 })),
      scrape_results: Type.Optional(Type.Boolean({ description: "Retrieve full content for each result" })),
    }),
    async execute(_id, params, signal) {
      const config = await loadConfig();
      const result = await request(config, "/api/v1/search", {
        query: params.query,
        limit: params.limit ?? 10,
        scrapeResults: params.scrape_results ?? false,
      }, signal);
      return { content: [{ type: "text", text: formatOutput(result) }], details: { endpoint: endpointFor(config), result } };
    },
  });

  pi.registerTool({
    name: "essence_scrape",
    label: "Essence Scrape",
    description: "Retrieve a web page as clean, LLM-ready Markdown using the active Essence endpoint, with optional Chromium browser rendering.",
    promptSnippet: "Retrieve web pages as clean Markdown with HTTP or browser rendering",
    promptGuidelines: ["Use essence_scrape to read a specific web page, especially JavaScript-heavy pages that need browser rendering."],
    parameters: Type.Object({
      url: Type.String({ description: "Fully qualified URL to retrieve" }),
      engine: Type.Optional(StringEnum(["auto", "http", "browser"] as const)),
      only_main_content: Type.Optional(Type.Boolean()),
    }),
    async execute(_id, params, signal) {
      const config = await loadConfig();
      const result = await request(config, "/api/v1/scrape", {
        url: params.url,
        formats: ["markdown", "links", "metadata"],
        engine: params.engine ?? "auto",
        onlyMainContent: params.only_main_content ?? true,
      }, signal);
      return { content: [{ type: "text", text: formatOutput(result) }], details: { endpoint: endpointFor(config), result } };
    },
  });

  pi.registerTool({
    name: "essence_crawl",
    label: "Essence Crawl",
    description: "Crawl a website through the active Essence endpoint, respecting robots.txt and configured rate limits.",
    promptSnippet: "Crawl websites through the active Essence endpoint",
    promptGuidelines: ["Use essence_crawl only when the user needs multiple pages from one site."],
    parameters: Type.Object({
      url: Type.String({ description: "Site URL to crawl" }),
      max_depth: Type.Optional(Type.Integer({ minimum: 0, maximum: 5 })),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
    }),
    async execute(_id, params, signal) {
      const config = await loadConfig();
      const result = await request(config, "/api/v1/crawl", {
        url: params.url,
        maxDepth: params.max_depth ?? 1,
        limit: params.limit ?? 20,
      }, signal);
      return { content: [{ type: "text", text: formatOutput(result) }], details: { endpoint: endpointFor(config), result } };
    },
  });
}
