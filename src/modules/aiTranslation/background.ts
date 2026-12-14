import { warnBackground } from "@core/logger";
import {
  getAiTranslationTimeoutMs,
  normalizeAiModel,
  parseAiEndpoint,
  type AiApi,
  type AiTranslationConfig,
} from "./config";
import { buildAiTranslationPrompt } from "./prompt";
import {
  AI_TRANSLATION_PORT,
  type AiTranslatedLine,
  type AiTranslationError,
  type AiTranslationMessage,
  type AiTranslationRequest,
  isTranslationLanguageCode,
  MAX_AI_BATCH_CHARACTERS,
  MAX_AI_BATCH_LINES,
  MAX_AI_RESPONSE_CHARACTERS,
  TRANSLATION_PREFERENCE_ACTION,
  type TranslationPreference,
} from "./protocol";
import { readCachedAiTranslation, readTranslationSettings, saveCachedAiTranslation } from "./storage";
import { readAiTranslationStream, readResponsesText } from "./stream";

const HTTP_ERRORS: Partial<Record<number, AiTranslationError>> = {
  400: "parameters",
  401: "authentication",
  402: "billing",
  403: "authentication",
  404: "notFound",
  408: "timeout",
  422: "parameters",
  429: "rateLimit",
};

async function getTranslationCacheKey(endpoint: string, body: string): Promise<string> {
  const request = new TextEncoder().encode(JSON.stringify([endpoint, body]));
  const digest = await crypto.subtle.digest("SHA-256", request);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

function isMusicTab(sender?: chrome.runtime.MessageSender): boolean {
  return (
    sender?.id === chrome.runtime.id &&
    sender.frameId === 0 &&
    URL.parse(sender.url ?? "")?.origin === "https://music.youtube.com"
  );
}

function isTranslationRequest(value: unknown): value is AiTranslationRequest {
  if (!value || typeof value !== "object") return false;
  const { revision, targetLanguage, sourceLanguage, lines } = value as AiTranslationRequest;
  if (
    typeof revision !== "string" ||
    revision.length !== 36 ||
    !isTranslationLanguageCode(targetLanguage) ||
    (sourceLanguage !== undefined && !isTranslationLanguageCode(sourceLanguage)) ||
    !Array.isArray(lines) ||
    lines.length === 0 ||
    lines.length > MAX_AI_BATCH_LINES
  )
    return false;

  const ids = new Set<number>();
  let characters = 0;
  for (const line of lines) {
    if (!line || !Number.isSafeInteger(line.id) || line.id < 0 || ids.has(line.id) || typeof line.text !== "string") {
      return false;
    }
    ids.add(line.id);
    characters += line.text.length;
  }
  return characters <= MAX_AI_BATCH_CHARACTERS;
}

function readTranslatedLine(value: unknown, remainingIds: Set<number>): AiTranslatedLine | null {
  if (!value || typeof value !== "object") return null;
  const { id, text, sourceLanguage } = value as Partial<AiTranslatedLine>;
  if (typeof id !== "number" || (text !== null && typeof text !== "string") || !remainingIds.delete(id)) return null;
  return {
    id,
    text: text?.trim() || null,
    sourceLanguage: isTranslationLanguageCode(sourceLanguage) ? sourceLanguage : undefined,
  };
}

function parseTranslatedLines(content: unknown, request: AiTranslationRequest): AiTranslatedLine[] | null {
  if (typeof content !== "string" || content.length > MAX_AI_RESPONSE_CHARACTERS) return null;
  const json = content.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, "$1");
  const parsed: unknown = JSON.parse(json);
  if (!Array.isArray(parsed) || parsed.length !== request.lines.length) return null;

  const remainingIds = new Set(request.lines.map(line => line.id));
  const lines: AiTranslatedLine[] = [];
  for (const value of parsed) {
    const line = readTranslatedLine(value, remainingIds);
    if (!line) return null;
    lines.push(line);
  }
  return lines;
}

function requestBody(ai: AiTranslationConfig, api: AiApi, openRouter: boolean, request: AiTranslationRequest) {
  const model = normalizeAiModel(ai.model, openRouter);
  const instructions = buildAiTranslationPrompt(ai);
  const input = JSON.stringify({
    targetLanguage: request.targetLanguage,
    sourceLanguageHint: request.sourceLanguage,
    lines: request.lines,
  });
  if (api === "responses") {
    return {
      model,
      instructions,
      input,
      store: false,
      temperature: ai.temperature,
      reasoning: ai.reasoningEffort ? { effort: ai.reasoningEffort } : undefined,
      max_output_tokens: ai.maxCompletionTokens,
    };
  }
  return {
    model,
    temperature: ai.temperature,
    reasoning_effort: ai.reasoningEffort,
    max_completion_tokens: ai.maxCompletionTokens,
    messages: [
      { role: "system", content: instructions },
      { role: "user", content: input },
    ],
  };
}

async function translate(
  request: AiTranslationRequest,
  cancelled: AbortSignal,
  send: (message: AiTranslationMessage) => void
): Promise<AiTranslationMessage> {
  const timeout = new AbortController();
  const signal = AbortSignal.any([cancelled, timeout.signal]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let keepAlive: ReturnType<typeof setInterval> | undefined;
  try {
    const { engine, revision, ai } = await readTranslationSettings();
    if (engine !== "ai" || revision !== request.revision || cancelled.aborted) return { status: "cancelled" };
    const endpoint = ai && parseAiEndpoint(ai.endpoint);
    if (!ai || !endpoint) return { status: "error", error: "connection" };

    const payload = requestBody(ai, endpoint.api, endpoint.openRouter, request);
    const cacheKey = await getTranslationCacheKey(endpoint.endpoint, JSON.stringify(payload));
    const cached = await readCachedAiTranslation(cacheKey).catch(() => {
      warnBackground("AI translation cache read failed");
      return undefined;
    });
    signal.throwIfAborted();
    if (cached) {
      send({ status: "progress", lines: cached });
      return { status: "complete" };
    }
    if (!(await chrome.permissions.contains({ origins: [endpoint.permission] }))) {
      return { status: "error", error: "permission" };
    }
    signal.throwIfAborted();

    send({ status: "requesting" });
    const timeoutMs = getAiTranslationTimeoutMs(ai.timeoutSeconds);
    const resetTimeout = () => {
      clearTimeout(timer);
      timer = setTimeout(() => timeout.abort(), timeoutMs);
    };
    resetTimeout();
    if (ai.stream || timeoutMs >= 30_000) {
      keepAlive = setInterval(() => void chrome.runtime.getPlatformInfo().catch(() => timeout.abort()), 20_000);
    }
    const headers = new Headers({ "Content-Type": "application/json" });
    if (ai.apiKey) headers.set("Authorization", `Bearer ${ai.apiKey}`);
    if (ai.stream) headers.set("Accept", "text/event-stream, application/json");
    const response = await fetch(endpoint.endpoint, {
      method: "POST",
      headers,
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
      signal,
      body: JSON.stringify({ ...payload, stream: ai.stream || undefined }),
    });
    if (!response.ok) {
      return { status: "error", error: HTTP_ERRORS[response.status] ?? "connection", httpStatus: response.status };
    }

    const streamed = ai.stream && response.headers.get("content-type")?.toLowerCase().startsWith("text/event-stream");
    let content: unknown;
    if (streamed && response.body) {
      const remaining = new Set(request.lines.map(line => line.id));
      content = await readAiTranslationStream(
        response.body,
        value => {
          const line = readTranslatedLine(value, remaining);
          if (!line) throw new SyntaxError("Invalid streamed translation");
          if (line.text) send({ status: "progress", lines: [line] });
        },
        resetTimeout,
        endpoint.api
      );
    } else {
      const json = await response.json();
      content = endpoint.api === "responses" ? readResponsesText(json) : json?.choices?.[0]?.message?.content;
    }
    clearTimeout(timer);
    signal.throwIfAborted();
    const lines = parseTranslatedLines(content, request);
    if (!lines) return { status: "error", error: "response" };
    if (!streamed) send({ status: "progress", lines });
    await saveCachedAiTranslation(cacheKey, lines).catch(() => warnBackground("AI translation cache write failed"));
    return { status: "complete" };
  } catch (error) {
    if (cancelled.aborted) return { status: "cancelled" };
    if (timeout.signal.aborted) return { status: "error", error: "timeout" };
    return { status: "error", error: error instanceof SyntaxError ? "response" : "connection" };
  } finally {
    clearTimeout(timer);
    clearInterval(keepAlive);
  }
}

export function initAiTranslation(): void {
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.action !== TRANSLATION_PREFERENCE_ACTION || !isMusicTab(sender)) return;
    void readTranslationSettings().then(
      ({ engine, revision }) => respond({ engine, revision } satisfies TranslationPreference),
      () => respond(null)
    );
    return true;
  });

  chrome.runtime.onConnect.addListener(port => {
    if (port.name !== AI_TRANSLATION_PORT) return;
    if (!isMusicTab(port.sender)) {
      port.disconnect();
      return;
    }
    const controller = new AbortController();
    port.onDisconnect.addListener(() => controller.abort());
    const start = (message: unknown) => {
      port.onMessage.removeListener(start);
      if (!isTranslationRequest(message)) {
        port.disconnect();
        return;
      }
      const send = (reply: AiTranslationMessage) => {
        if (!controller.signal.aborted) port.postMessage(reply);
      };
      void translate(message, controller.signal, send)
        .then(send)
        .catch(() => controller.abort());
    };
    port.onMessage.addListener(start);
  });
}
