export const AI_TRANSLATION_PORT = "blyrics-ai-translation";
export const TRANSLATION_PREFERENCE_ACTION = "getLyricTranslationPreference";
export const MAX_AI_BATCH_LINES = 100;
export const MAX_AI_BATCH_CHARACTERS = 7_000;
export const MAX_AI_RESPONSE_CHARACTERS = MAX_AI_BATCH_CHARACTERS * 8;

export interface TranslationPreference {
  engine: "google" | "ai";
  revision: string;
}

export interface AiTranslationLine {
  id: number;
  text: string;
}

export interface AiTranslationRequest {
  revision: string;
  targetLanguage: string;
  sourceLanguage?: string;
  lines: AiTranslationLine[];
}

export interface AiTranslatedLine {
  id: number;
  text: string | null;
  sourceLanguage?: string;
}

export type AiTranslationError =
  | "permission"
  | "authentication"
  | "billing"
  | "notFound"
  | "parameters"
  | "rateLimit"
  | "timeout"
  | "response"
  | "connection";

export interface AiTranslationFailure {
  error: AiTranslationError;
  httpStatus?: number;
}

export type AiTranslationMessage =
  | { status: "requesting" }
  | { status: "progress"; lines: AiTranslatedLine[] }
  | { status: "complete" }
  | { status: "cancelled" }
  | ({ status: "error" } & AiTranslationFailure);

export function isTranslationLanguageCode(value: unknown): value is string {
  return typeof value === "string" && /^[a-z]{2,8}(?:[-_][a-z0-9]{1,8}){0,4}$/i.test(value);
}
