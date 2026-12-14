import { t } from "@core/i18n";
import { logCore } from "@core/logger";
import { showLyricsMessage, showLyricsProgress } from "@modules/ui/dom";
import {
  AI_TRANSLATION_PORT,
  type AiTranslatedLine,
  type AiTranslationError,
  type AiTranslationFailure,
  type AiTranslationLine,
  type AiTranslationMessage,
  type AiTranslationRequest,
  isTranslationLanguageCode,
  MAX_AI_BATCH_CHARACTERS,
  MAX_AI_BATCH_LINES,
  TRANSLATION_PREFERENCE_ACTION,
  type TranslationPreference,
} from "./protocol";

export async function getTranslationPreference(): Promise<TranslationPreference | null> {
  try {
    return await chrome.runtime.sendMessage({ action: TRANSLATION_PREFERENCE_ACTION });
  } catch (error) {
    logCore("Failed to read translation preference", error);
    return null;
  }
}

const errors: Record<AiTranslationError, string> = {
  permission: "options_translation_aiPermissionDenied",
  authentication: "lyrics_translation_aiAuthentication",
  billing: "lyrics_translation_aiBilling",
  notFound: "lyrics_translation_aiNotFound",
  parameters: "lyrics_translation_aiParameters",
  rateLimit: "lyrics_translation_aiRateLimit",
  timeout: "lyrics_translation_aiTimeout",
  response: "lyrics_translation_aiResponse",
  connection: "lyrics_translation_aiConnection",
};

function describe({ error, httpStatus }: AiTranslationFailure): string {
  const message = t(errors[error]);
  return httpStatus ? `${message} (HTTP ${httpStatus})` : message;
}

type Result = Exclude<AiTranslationMessage, { status: "progress" | "requesting" }>;

function requestBatch(
  request: AiTranslationRequest,
  signal: AbortSignal,
  display: (lines: AiTranslatedLine[]) => void
): Promise<Result> {
  return new Promise(resolve => {
    const port = chrome.runtime.connect({ name: AI_TRANSLATION_PORT });
    const pending: AiTranslatedLine[] = [];
    let hideProgress: (() => void) | undefined;
    let scheduled: ReturnType<typeof setTimeout> | undefined;
    let result: Result | undefined;

    function finish(reply: Result) {
      hideProgress?.();
      clearTimeout(scheduled);
      signal.removeEventListener("abort", cancel);
      port.onDisconnect.removeListener(disconnected);
      port.onMessage.removeListener(receive);
      port.disconnect();
      resolve(reply);
    }

    function cancel() {
      finish({ status: "cancelled" });
    }

    function disconnected() {
      void chrome.runtime.lastError;
      result ??= { status: "error", error: "connection" };
      if (!pending.length) finish(result);
    }

    // A layout pass measures every changed line. Limit its work even if a whole stream arrives at once.
    function drain() {
      scheduled = undefined;
      if (signal.aborted) return cancel();
      try {
        display(pending.splice(0, document.hidden ? pending.length : 3));
      } catch (error) {
        logCore("Could not display AI translations", error);
        finish({ status: "error", error: "response" });
        return;
      }
      if (pending.length) scheduled = setTimeout(drain, result ? 32 : 80);
      else if (result) finish(result);
    }

    function receive(reply: AiTranslationMessage) {
      if (reply.status === "requesting") {
        hideProgress = showLyricsProgress(t("lyrics_translation_aiLoading"), signal);
      } else if (reply.status === "progress") {
        pending.push(...reply.lines);
        scheduled ??= setTimeout(drain, 160);
      } else if (reply.status === "cancelled" || !pending.length) {
        finish(reply);
      } else {
        result = reply;
        hideProgress?.();
        clearTimeout(scheduled);
        drain();
      }
    }

    signal.addEventListener("abort", cancel, { once: true });
    port.onMessage.addListener(receive);
    port.onDisconnect.addListener(disconnected);
    try {
      port.postMessage(request);
    } catch (error) {
      logCore("Could not start AI translation", error);
      finish({ status: "error", error: "connection" });
    }
  });
}

export async function translateWithAi(
  revision: string,
  targetLanguage: string,
  sourceLanguage: string | null | undefined,
  items: readonly { index: number; text: string }[],
  signal: AbortSignal,
  display: (lines: AiTranslatedLine[]) => void
): Promise<void> {
  let failure: string | undefined;
  try {
    let offset = 0;
    while (!signal.aborted && offset < items.length) {
      const lines: AiTranslationLine[] = [];
      let size = 0;
      while (offset < items.length && lines.length < MAX_AI_BATCH_LINES) {
        const { index, text } = items[offset];
        if (text.length > MAX_AI_BATCH_CHARACTERS) {
          failure = t(errors.response);
          offset++;
          continue;
        }
        if (size + text.length > MAX_AI_BATCH_CHARACTERS) break;
        lines.push({ id: index, text });
        size += text.length;
        offset++;
      }
      if (!lines.length) break;
      const reply = await requestBatch(
        {
          revision,
          targetLanguage,
          lines,
          sourceLanguage: isTranslationLanguageCode(sourceLanguage) ? sourceLanguage : undefined,
        },
        signal,
        display
      );
      if (reply.status === "error") failure = describe(reply);
      if (reply.status !== "complete") break;
    }
  } catch (error) {
    logCore("AI translation interrupted", error);
    failure = t(errors.connection);
  }
  if (failure && !signal.aborted) showLyricsMessage(failure);
}
