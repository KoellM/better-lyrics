export type AiPromptMode = "enhanced" | "original" | "custom";

export interface AiTranslationConfig {
  endpoint: string;
  model: string;
  apiKey: string;
  temperature?: number;
  reasoningEffort?: string;
  maxCompletionTokens?: number;
  timeoutSeconds?: number;
  stream?: boolean;
  promptMode?: AiPromptMode;
  prompt?: string;
}

export const DEFAULT_AI_TIMEOUT_SECONDS = 90;
export const MAX_AI_TIMEOUT_SECONDS = 300;

export function getAiTranslationTimeoutMs(seconds?: number): number {
  const timeout = seconds ?? DEFAULT_AI_TIMEOUT_SECONDS;
  return (
    (Number.isInteger(timeout) && timeout >= 1 && timeout <= MAX_AI_TIMEOUT_SECONDS
      ? timeout
      : DEFAULT_AI_TIMEOUT_SECONDS) * 1_000
  );
}

export function parseAiEndpoint(input: string): { endpoint: string; permission: string; openRouter: boolean } | null {
  const url = URL.parse(input.trim());
  if (!url || url.username || url.password || url.search || url.hash) return null;

  const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) return null;

  const permission = `${url.protocol}//${url.hostname}/*`;
  const path = url.pathname.replace(/\/+$/, "");
  const openRouter = url.protocol === "https:" && !url.port && /^(?:(?:eu|us)\.)?openrouter\.ai$/.test(url.hostname);
  // Older versions saved the Responses URL with the Chat Completions path appended.
  if (
    openRouter &&
    ["", "/v1", "/v1/chat/completions", "/api/v1/responses", "/api/v1/responses/chat/completions"].includes(path)
  ) {
    url.pathname = "/api/v1/chat/completions";
  } else {
    if (path.endsWith("/responses")) return null;
    url.pathname = path.endsWith("/chat/completions") ? path : `${path || "/v1"}/chat/completions`;
  }
  return { endpoint: url.href, permission, openRouter };
}

export function normalizeAiModel(model: string, openRouter: boolean): string {
  return openRouter && /^gpt-\d[^/]*$/.test(model) ? `openai/${model}` : model;
}
