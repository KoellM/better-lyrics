import { initI18n, loadLocaleOverride, t, uiLocale } from "@core/i18n";
import { errorCore, warnCore } from "@core/logger";
import {
  type AiApi,
  type AiPromptMode,
  DEFAULT_AI_TIMEOUT_SECONDS,
  MAX_AI_TIMEOUT_SECONDS,
  normalizeAiModel,
  parseAiEndpoint,
} from "@modules/aiTranslation/config";
import { buildAiTranslationPrompt, getAiPromptMode } from "@modules/aiTranslation/prompt";
import {
  clearAiTranslationCache,
  getAiTranslationCacheStats,
  readTranslationSettings,
  saveTranslationSettings,
  StaleSettingsError,
  type TranslationSettingsUpdate,
} from "@modules/aiTranslation/storage";
import { reloadYouTubeMusicLyrics } from "./reloadLyrics";

const input = (id: string) => document.getElementById(id) as HTMLInputElement;
const form = document.querySelector("form")!;
const fields = form.querySelector("fieldset")!;
const status = form.querySelector("output")!;
const apiTypes = form.elements.namedItem("api-type") as RadioNodeList;
const endpoint = input("endpoint");
const model = input("model");
const key = input("key");
const stream = input("stream");
const temperature = input("temperature");
const reasoning = input("reasoning");
const tokens = input("tokens");
const timeout = input("timeout");
const promptModes = form.elements.namedItem("prompt-mode") as RadioNodeList;
const promptHint = document.getElementById("prompt-hint")!;
const promptPreview = form.querySelector<HTMLDetailsElement>("#prompt-preview")!;
const prompt = form.querySelector("textarea")!;
const builtin = document.querySelector<HTMLButtonElement>("#builtin")!;
const removeKey = document.querySelector<HTMLButtonElement>("#remove-key")!;
const clearCache = document.querySelector<HTMLButtonElement>("#clear-cache")!;
const cacheStats = document.getElementById("cache-stats")!;

async function refreshCacheStats() {
  try {
    const { count, limit, bytes } = await getAiTranslationCacheStats();
    const locale = uiLocale();
    const scale = bytes < 1_000 ? 0 : bytes < 1_000_000 ? 1 : 2;
    const size = (bytes / 1_000 ** scale).toLocaleString(locale, {
      style: "unit",
      unit: ["byte", "kilobyte", "megabyte"][scale],
      maximumFractionDigits: 1,
    });
    cacheStats.textContent = t("options_translation_aiCacheStats", [
      count.toLocaleString(locale),
      limit.toLocaleString(locale),
      size,
    ]);
  } catch {
    warnCore("Could not read AI translation cache statistics");
    cacheStats.textContent = t("options_translation_aiCacheStatsFailed");
  }
}

function report(message: string, kind: "error" | "success" | "info" = "info") {
  status.textContent = message;
  status.dataset.kind = kind;
}

function invalid(field: HTMLInputElement | HTMLTextAreaElement, message: string) {
  const details = field.closest("details");
  if (details) details.open = true;
  field.setCustomValidity(message);
  field.reportValidity();
  field.setCustomValidity("");
  report(message, "error");
}

const promptHints: Record<AiPromptMode, string> = {
  enhanced: "options_translation_aiPromptEnhancedHint",
  original: "options_translation_aiPromptOriginalHint",
  custom: "options_translation_aiPromptHint",
};

function showPromptMode() {
  const mode = promptModes.value as AiPromptMode;
  promptHint.textContent = t(promptHints[mode]);
  prompt.hidden = mode !== "custom";
  promptPreview.hidden = mode === "custom";
  if (!promptPreview.hidden) {
    promptPreview.querySelector("div")!.textContent = buildAiTranslationPrompt({ promptMode: mode });
  }
}

async function requestAccess(permission: string): Promise<boolean> {
  try {
    return await chrome.permissions.request({ origins: [permission] });
  } catch {
    warnCore("Could not request AI translation host access");
    return false;
  }
}

async function initialize() {
  await loadLocaleOverride();
  initI18n();
  let stored = await readTranslationSettings();
  const { ai } = stored;
  endpoint.value = ai?.endpoint ?? "";
  apiTypes.value = parseAiEndpoint(endpoint.value)?.api ?? "chat";
  model.value = ai?.model ?? "";
  stream.checked = ai?.stream ?? false;
  temperature.value = ai?.temperature?.toString() ?? "";
  reasoning.value = ai?.reasoningEffort ?? "";
  tokens.value = ai?.maxCompletionTokens?.toString() ?? "";
  timeout.value = ai?.timeoutSeconds?.toString() ?? "";
  timeout.placeholder = String(DEFAULT_AI_TIMEOUT_SECONDS);
  timeout.max = String(MAX_AI_TIMEOUT_SECONDS);
  prompt.value = ai?.prompt ?? "";
  promptModes.value = getAiPromptMode(ai);
  showPromptMode();
  document.getElementById("prompt-modes")!.addEventListener("change", showPromptMode);

  function selectedEndpoint() {
    return parseAiEndpoint(endpoint.value, apiTypes.value as AiApi);
  }

  function updateKey() {
    const saved = stored.ai;
    const url = selectedEndpoint();
    const matches = saved?.apiKey && url && parseAiEndpoint(saved.endpoint)?.endpoint === url.endpoint;
    removeKey.hidden = !matches || !!key.value;
    key.placeholder = t(matches ? "options_translation_aiKeyStored" : "options_translation_aiKeyOptional");
  }

  function showEngine() {
    const useAi = stored.engine === "ai";
    document.getElementById("current")!.textContent = useAi
      ? `AI · ${stored.ai?.model ?? ""}`
      : t("options_translation_engineBuiltin");
    builtin.hidden = !useAi;
    updateKey();
  }

  async function save(update: TranslationSettingsUpdate, permission?: string) {
    if (fields.disabled) return;
    fields.disabled = builtin.disabled = true;
    report(t("options_translation_saving"));
    // Start the permission request inside the click. A denial must not discard the local configuration.
    const access = permission ? requestAccess(permission) : true;
    try {
      stored = await saveTranslationSettings(stored.revision, update);
      if ("config" in update) {
        key.value = "";
        endpoint.value = update.config.endpoint;
        model.value = update.config.model;
        prompt.value = update.config.prompt ?? "";
      }
      showEngine();
      if (await access) {
        report(
          t("removeKey" in update ? "options_translation_aiKeyRemoved" : "options_translation_engineApplied"),
          "success"
        );
      } else {
        report(t("options_translation_savedNeedsAccess"), "error");
      }
    } catch (error) {
      errorCore("Could not save translation settings");
      report(
        t(error instanceof StaleSettingsError ? "options_translation_stale" : "options_translation_engineSaveFailed"),
        "error"
      );
      return;
    } finally {
      fields.disabled = builtin.disabled = false;
    }
    void reloadYouTubeMusicLyrics().catch(() => warnCore("Could not notify music tabs of the translation change"));
  }

  form.addEventListener("submit", event => {
    event.preventDefault();
    const url = selectedEndpoint();
    if (!url) return invalid(endpoint, t("options_translation_aiInvalidEndpoint"));
    if (!model.value.trim()) return invalid(model, t("options_translation_aiModelRequired"));
    const apiKey = key.value.trim();
    if (apiKey && !/^[\x21-\x7e]+$/.test(apiKey)) return invalid(key, t("options_translation_aiInvalidKey"));
    if (!temperature.validity.valid) return invalid(temperature, t("options_translation_aiInvalidTemperature"));
    const effort = reasoning.value.trim();
    if (effort && !/^[a-z0-9][a-z0-9_-]{0,31}$/i.test(effort))
      return invalid(reasoning, t("options_translation_aiInvalidReasoning"));
    if (!tokens.validity.valid || (tokens.value && !Number.isSafeInteger(tokens.valueAsNumber))) {
      return invalid(tokens, t("options_translation_aiInvalidCompletionTokens"));
    }
    if (!timeout.validity.valid) return invalid(timeout, t("options_translation_aiInvalidTimeout", timeout.max));
    const promptMode = promptModes.value as AiPromptMode;
    const instructions = prompt.value.trim();
    if (promptMode === "custom" && !instructions) return invalid(prompt, t("options_translation_aiPromptRequired"));
    void save(
      {
        engine: "ai",
        config: {
          endpoint: url.endpoint,
          model: normalizeAiModel(model.value.trim(), url.openRouter),
          apiKey,
          stream: stream.checked,
          temperature: temperature.value ? temperature.valueAsNumber : undefined,
          reasoningEffort: effort || undefined,
          maxCompletionTokens: tokens.value ? tokens.valueAsNumber : undefined,
          timeoutSeconds: timeout.value ? timeout.valueAsNumber : undefined,
          promptMode,
          prompt: instructions || undefined,
        },
      },
      url.permission
    );
  });

  form.addEventListener("input", () => report(t("options_translation_unsaved")));
  endpoint.addEventListener("input", () => {
    const url = parseAiEndpoint(endpoint.value);
    if (url?.hasApiPath) apiTypes.value = url.api;
    updateKey();
  });
  document.getElementById("api-types")!.addEventListener("change", () => {
    const url = selectedEndpoint();
    if (url?.hasApiPath) endpoint.value = url.endpoint;
    updateKey();
  });
  key.addEventListener("input", updateKey);
  builtin.addEventListener("click", () => void save({ engine: "google" }));
  removeKey.addEventListener("click", () => void save({ removeKey: true }));
  clearCache.addEventListener("click", async () => {
    clearCache.disabled = true;
    try {
      await clearAiTranslationCache();
      await refreshCacheStats();
      report(t("options_translation_aiCacheCleared"), "success");
    } catch {
      errorCore("Could not clear the AI translation cache");
      report(t("options_translation_aiCacheClearFailed"), "error");
    } finally {
      clearCache.disabled = false;
    }
  });

  showEngine();
  fields.disabled = false;
  void refreshCacheStats();
  window.addEventListener("focus", refreshCacheStats);
  const showHint = (enabled: boolean) => {
    document.getElementById("disabled-hint")!.hidden = enabled;
  };
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "sync" && changes.isTranslateEnabled) showHint(!!changes.isTranslateEnabled.newValue);
  });
  const settings = await chrome.storage.sync.get({ isTranslateEnabled: false });
  showHint(!!settings.isTranslateEnabled);
  const url = ai && parseAiEndpoint(ai.endpoint);
  if (stored.engine === "ai" && url && !(await chrome.permissions.contains({ origins: [url.permission] }))) {
    report(t("options_translation_savedNeedsAccess"), "error");
  }
}

void initialize().catch(() => {
  errorCore("Could not load translation settings");
  report(t("options_translation_engineSaveFailed"), "error");
});
