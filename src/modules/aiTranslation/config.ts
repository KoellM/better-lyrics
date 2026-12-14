export type AiPromptMode = "enhanced" | "original" | "custom";
export type AiApi = "chat" | "responses";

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

export function parseAiEndpoint(input: string, preferredApi?: AiApi) {
  const url = URL.parse(input.trim());
  if (!url || url.username || url.password || url.search || url.hash) return null;

  const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) return null;

  const permission = `${url.protocol}//${url.hostname}/*`;
  const path = url.pathname.replace(/\/+$/, "");
  const openRouter = url.protocol === "https:" && !url.port && /^(?:(?:eu|us)\.)?openrouter\.ai$/.test(url.hostname);
  const suffix = path.match(/\/(?:chat\/completions|responses)$/)?.[0];
  const api: AiApi = preferredApi ?? (suffix === "/responses" ? "responses" : "chat");
  let base = suffix ? path.slice(0, -suffix.length) : path || "/v1";
  // Older OpenRouter settings could contain /api/v1/responses/chat/completions.
  if (openRouter && ["", "/v1", "/api/v1/responses"].includes(base)) base = "/api/v1";
  url.pathname = base + (api === "responses" ? "/responses" : "/chat/completions");
  return { endpoint: url.href, permission, openRouter, api, hasApiPath: !!suffix };
}

export function normalizeAiModel(model: string, openRouter: boolean): string {
  return openRouter && /^gpt-\d[^/]*$/.test(model) ? `openai/${model}` : model;
}
