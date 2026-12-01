import assert from "node:assert/strict";
import test from "node:test";
import {
  getPosePreloadProgress,
  isPoseLandmarkerReady,
  readResponseBytesWithProgress,
} from "../src/studio/web/pose.js";

function makeStreamResponse(
  chunks: readonly Uint8Array[],
  headers: Record<string, string> = {},
): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers });
}

test("readResponseBytesWithProgress streams chunks, reports progress, and stitches exact bytes", async () => {
  const part1 = new Uint8Array([1, 2, 3, 4]);
  const part2 = new Uint8Array([5, 6, 7]);
  const part3 = new Uint8Array([8, 9, 10]);
  const response = makeStreamResponse([part1, part2, part3], {
    "content-length": "10",
  });

  const events: Array<{ loaded: number; total: number }> = [];
  const bytes = await readResponseBytesWithProgress(response, {
    fallbackTotalBytes: 99,
    collectBytes: true,
    onProgress: (loaded, total) => {
      events.push({ loaded, total });
    },
  });

  assert.deepEqual(Array.from(bytes), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(events, [
    { loaded: 4, total: 10 },
    { loaded: 7, total: 10 },
    { loaded: 10, total: 10 },
  ]);
});

test("readResponseBytesWithProgress supports fallback size and drain-without-retaining mode", async () => {
  const part1 = new Uint8Array(6).fill(11);
  const part2 = new Uint8Array(8).fill(22);
  const response = makeStreamResponse([part1, part2]);

  const events: Array<{ loaded: number; total: number }> = [];
  const bytes = await readResponseBytesWithProgress(response, {
    fallbackTotalBytes: 10,
    collectBytes: false,
    onProgress: (loaded, total) => {
      events.push({ loaded, total });
    },
  });

  assert.equal(bytes.byteLength, 0);
  assert.deepEqual(events, [
    { loaded: 6, total: 10 },
    { loaded: 14, total: 14 },
  ]);
});

test("readResponseBytesWithProgress falls back cleanly when response.body is unavailable", async () => {
  const payload = new Uint8Array([42, 43, 44, 45]);
  const fakeResponse = {
    headers: new Headers({ "content-length": "4" }),
    body: null,
    async arrayBuffer() {
      return payload.buffer.slice(0);
    },
  } as unknown as Response;

  const events: Array<{ loaded: number; total: number }> = [];
  const bytes = await readResponseBytesWithProgress(fakeResponse, {
    fallbackTotalBytes: 4,
    collectBytes: true,
    onProgress: (loaded, total) => {
      events.push({ loaded, total });
    },
  });

  assert.deepEqual(Array.from(bytes), [42, 43, 44, 45]);
  assert.deepEqual(events, [{ loaded: 4, total: 4 }]);
  assert.equal(isPoseLandmarkerReady(), false);
  assert.equal(getPosePreloadProgress(), null);
});
