import assert from "node:assert/strict";
import { readAiTranslationStream } from "./stream";

const first = { id: 7, text: '潮声 {响起} "又一次"' };
const second = { id: 2, text: "副歌" };
const encodeEvent = (content: string): Buffer =>
  Buffer.from(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\r\n\r\n`);
const { readable, writable } = new TransformStream<Uint8Array>();
const writer = writable.getWriter();
const received: unknown[] = [];
const firstContent = Promise.withResolvers<void>();
let contentEvents = 0;
const firstLine = Promise.withResolvers<unknown>();
const result = readAiTranslationStream(
  readable,
  line => {
    received.push(line);
    firstLine.resolve(line);
  },
  () => {
    contentEvents++;
    firstContent.resolve();
  }
);

const fence = "`".repeat(3);
const firstObject = JSON.stringify(first);
const splitEscape = firstObject.indexOf('\\"') + 1;
const openingFrame = encodeEvent(`${fence}json\n[${firstObject.slice(0, splitEscape)}`);
const splitUtf8 = openingFrame.indexOf("潮") + 1;
await writer.write(Buffer.from(": keep-alive\n\n"));
await writer.write(encodeEvent(""));
await writer.write(openingFrame.subarray(0, splitUtf8));
await writer.write(openingFrame.subarray(splitUtf8, openingFrame.length - 3));
await writer.write(openingFrame.subarray(openingFrame.length - 3));
await firstContent.promise;
assert.deepEqual(
  [contentEvents, received.length],
  [1, 0],
  "only model output resets the idle timer before a line ends"
);
await writer.write(encodeEvent(firstObject.slice(splitEscape)));

assert.deepEqual(
  await Promise.race([
    firstLine.promise,
    result.then(() => {
      throw new Error("Expected a complete lyric line before stream completion");
    }),
  ]),
  first,
  "per-line progress survives splits in UTF-8, SSE framing, and JSON escaping"
);

await writer.write(encodeEvent(`,${JSON.stringify(second)}]\n${fence}`));
await writer.write(Buffer.from("data: [DONE]\n\n"));
assert.equal(await result, `${fence}json\n${JSON.stringify([first, second])}\n${fence}`);
assert.deepEqual(received, [first, second]);

const translated = JSON.stringify([first]);
const responseFrames = (terminal: string) =>
  new Response(
    [
      { type: "response.reasoning_summary_text.delta", delta: "ignored" },
      { type: "response.output_text.delta", delta: translated },
      { type: "response.output_text.done", text: translated },
      {
        type: terminal,
        response: { output: [{ type: "message", content: [{ type: "output_text", text: translated }] }] },
      },
    ]
      .map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
      .join("")
  ).body!;
const progress: unknown[] = [];
const readResponse = (terminal: string) =>
  readAiTranslationStream(
    responseFrames(terminal),
    line => progress.push(line),
    () => undefined,
    "responses"
  );
assert.equal(await readResponse("response.completed"), translated);
assert.deepEqual(progress, [first], "final text snapshots must not replay streamed lyrics");
await assert.rejects(
  readResponse("response.incomplete"),
  SyntaxError,
  "a finished text part can still belong to an incomplete response"
);
console.log("AI translation stream self-check passed");
