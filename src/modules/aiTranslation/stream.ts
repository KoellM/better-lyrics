import { warnBackground } from "@core/logger";
import type { AiApi } from "./config";
import { MAX_AI_RESPONSE_CHARACTERS } from "./protocol";

const MAX_SSE_EVENT_CHARACTERS = MAX_AI_RESPONSE_CHARACTERS * 8;

async function* readSseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  let data = "";
  let previousEndedWithCr = false;

  try {
    for (;;) {
      const { done, value: bytes } = await reader.read();
      if (done) return;
      const value = decoder.decode(bytes, { stream: true });
      if (!value) continue;

      const text = previousEndedWithCr && value.startsWith("\n") ? value.slice(1) : value;
      previousEndedWithCr = value.endsWith("\r");
      pending += text.replace(/\r\n?/g, "\n");

      let start = 0;
      for (let end = pending.indexOf("\n"); end !== -1; end = pending.indexOf("\n", start)) {
        const line = pending.slice(start, end);
        start = end + 1;
        if (line === "") {
          if (data) yield data.slice(0, -1);
          data = "";
        } else if (line === "data" || line.startsWith("data:")) {
          data += `${line.slice(5).replace(/^ /, "")}\n`;
          if (data.length > MAX_SSE_EVENT_CHARACTERS) throw new SyntaxError("AI stream event too large");
        } else if (line.startsWith("event:") && line.slice(6).trim() === "error") {
          throw new SyntaxError("AI endpoint reported a stream error");
        }
      }
      pending = pending.slice(start);
      if (pending.length > MAX_SSE_EVENT_CHARACTERS) throw new SyntaxError("AI stream line too large");
    }
  } finally {
    void reader.cancel().catch(error => warnBackground("AI stream cleanup failed", error.name));
    reader.releaseLock();
  }
}

function createJsonArrayCollector(onObject: (value: unknown) => void) {
  let content = "";
  let cursor = 0;
  let itemStart = 0;
  let depth = 0;
  let inString = false;
  let escaped = false;
  let expectsObject = true;
  let closed = false;

  return {
    append(delta: string): void {
      content += delta;
      if (content.length > MAX_AI_RESPONSE_CHARACTERS) throw new SyntaxError("AI translation response too large");
      if (cursor === 0) {
        const opening = /^\s*(?:```(?:json)?\s*)?\[/i.exec(content);
        if (!opening) return;
        cursor = opening[0].length;
      }

      for (; !closed && cursor < content.length; cursor++) {
        const character = content[cursor];
        if (depth === 0) {
          if (/\s/.test(character)) continue;
          if (character === "]") {
            closed = true;
          } else if (!expectsObject && character === ",") {
            expectsObject = true;
          } else if (expectsObject && character === "{") {
            itemStart = cursor;
            depth = 1;
          } else {
            throw new SyntaxError("Expected a JSON translation object");
          }
        } else if (inString) {
          if (escaped) escaped = false;
          else if (character === "\\") escaped = true;
          else if (character === '"') inString = false;
        } else if (character === '"') {
          inString = true;
        } else if (character === "{") {
          depth++;
        } else if (character === "}") {
          depth--;
          if (depth === 0) {
            onObject(JSON.parse(content.slice(itemStart, cursor + 1)));
            expectsObject = false;
          }
        }
      }
    },
    getContent: (): string => content,
  };
}

interface ResponsesResult {
  status?: string;
  error?: unknown;
  incomplete_details?: unknown;
  output?: { type: string; content?: { type: string; text?: string }[] }[];
  output_text?: string;
}

export function readResponsesText(result: ResponsesResult | null): string {
  if (!result || result.error || result.incomplete_details || (result.status && result.status !== "completed")) {
    throw new SyntaxError("AI response did not complete");
  }
  let text = "";
  if (Array.isArray(result.output)) {
    for (const item of result.output) {
      if (item?.type !== "message" || !Array.isArray(item.content)) continue;
      for (const part of item.content) {
        if (part?.type === "refusal") throw new SyntaxError("AI translation refused");
        if (part?.type === "output_text" && typeof part.text === "string") text += part.text;
      }
    }
  }
  return text || (typeof result.output_text === "string" ? result.output_text : "");
}

export async function readAiTranslationStream(
  body: ReadableStream<Uint8Array>,
  onObject: (value: unknown) => void,
  onContent: () => void,
  api: AiApi = "chat"
): Promise<string> {
  const collector = createJsonArrayCollector(onObject);
  for await (const data of readSseData(body)) {
    if (!data) continue;
    if (data.trim() === "[DONE]") {
      if (api === "responses") break;
      return collector.getContent();
    }

    const event = JSON.parse(data) as {
      error?: unknown;
      type?: string;
      delta?: unknown;
      response?: ResponsesResult;
      choices?: { delta?: { content?: unknown }; finish_reason?: string | null }[];
    } | null;
    if (event?.error || event?.type === "error") throw new SyntaxError("AI endpoint reported a stream error");
    if (api === "responses") {
      switch (event?.type) {
        case "response.output_text.delta":
          if (typeof event.delta === "string" && event.delta) {
            onContent();
            collector.append(event.delta);
          }
          break;
        case "response.completed": {
          // A provider may send the full text only at completion. Never replay rows already shown.
          const final = event.response && readResponsesText(event.response);
          const streamed = collector.getContent();
          if (final && final !== streamed) {
            if (!final.startsWith(streamed)) throw new SyntaxError("Inconsistent AI response");
            collector.append(final.slice(streamed.length));
          }
          return collector.getContent();
        }
        case "response.failed":
        case "response.incomplete":
        case "response.cancelled":
        case "response.refusal.delta":
        case "response.refusal.done":
          throw new SyntaxError("AI translation stream was interrupted");
      }
      continue;
    }
    const choice = event?.choices?.[0];
    const content = choice?.delta?.content;
    if (typeof content === "string" && content.length > 0) {
      onContent();
      collector.append(content);
    }
    if (choice?.finish_reason === "stop") return collector.getContent();
    if (choice?.finish_reason) throw new SyntaxError("AI translation stream was interrupted");
  }
  throw new SyntaxError("AI translation stream ended before completion");
}
