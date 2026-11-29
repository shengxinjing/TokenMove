import type { MagpieChangePage, MagpieUsageRow } from "./types.js";

const CURSOR_ERROR_CODES = new Set([
  "cursor_invalid",
  "cursor_expired",
  "cursor_reset",
]);

export type MagpieNowCursorResult =
  | { ok: true; cursor: string }
  | { ok: false; error: string };

export type MagpieFetchPageResult =
  | { kind: "ok"; page: MagpieChangePage }
  | { kind: "cursor-expired"; status: number; code: string; message: string }
  | { kind: "unreachable"; error: string };

export interface MagpieClientOptions {
  baseUrl: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

function extractErrorDetails(body: unknown): {
  code: string | null;
  message: string | null;
} {
  if (body === null || typeof body !== "object") {
    return { code: null, message: null };
  }
  const obj = body as Record<string, unknown>;
  const nestedError =
    obj.error !== null && typeof obj.error === "object"
      ? (obj.error as Record<string, unknown>)
      : null;

  const rawCode = nestedError?.code ?? obj.code;
  const rawMessage = nestedError?.message ?? obj.message ?? obj.error;

  return {
    code: typeof rawCode === "string" ? rawCode : null,
    message: typeof rawMessage === "string" ? rawMessage : null,
  };
}

const NUMERIC_ACCOUNTING_FIELDS = [
  "out",
  "in",
  "reasoning",
  "reasoning_hidden",
  "cache_read",
  "cache_write",
] as const;

function isValidUsageRow(item: unknown): item is MagpieUsageRow {
  if (item === null || typeof item !== "object" || Array.isArray(item)) {
    return false;
  }
  const row = item as Record<string, unknown>;
  if (typeof row.id !== "string" || row.id.length === 0) {
    return false;
  }
  if (row.origin !== undefined && typeof row.origin !== "string") {
    return false;
  }
  if (row.t !== undefined) {
    if (typeof row.t !== "string" || !Number.isFinite(Date.parse(row.t))) {
      return false;
    }
  }
  for (const field of NUMERIC_ACCOUNTING_FIELDS) {
    const value = row[field];
    if (
      value !== undefined &&
      (typeof value !== "number" || !Number.isFinite(value) || value < 0)
    ) {
      return false;
    }
  }
  return true;
}

function parsePagePayload(body: unknown): MagpieChangePage | null {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return null;
  }
  const obj = body as Record<string, unknown>;
  if (
    !Array.isArray(obj.rows) ||
    typeof obj.next_cursor !== "string" ||
    obj.next_cursor.length === 0 ||
    typeof obj.has_more !== "boolean"
  ) {
    return null;
  }
  if (obj.deleted !== undefined && !Array.isArray(obj.deleted)) {
    return null;
  }

  const rows: MagpieUsageRow[] = [];
  for (const item of obj.rows) {
    if (!isValidUsageRow(item)) {
      return null;
    }
    rows.push(item);
  }

  const deleted: string[] = [];
  if (obj.deleted !== undefined) {
    for (const id of obj.deleted) {
      if (typeof id !== "string") {
        return null;
      }
      deleted.push(id);
    }
  }

  return {
    rows,
    deleted,
    next_cursor: obj.next_cursor,
    has_more: obj.has_more,
  };
}

export class MagpieClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: MagpieClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.timeoutMs = options.timeoutMs ?? 5_000;
  }

  private async requestText(url: string): Promise<
    | { ok: true; status: number; text: string }
    | { ok: false; error: string }
  > {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, this.timeoutMs);

    try {
      const response = await this.fetchImpl(url, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
      const text = await response.text();
      return { ok: true, status: response.status, text };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false, error: message };
    } finally {
      clearTimeout(timer);
    }
  }

  private parseJsonBestEffort(
    text: string,
  ): { ok: true; body: unknown } | { ok: false } {
    if (text.trim().length === 0) {
      return { ok: true, body: null };
    }
    try {
      return { ok: true, body: JSON.parse(text) as unknown };
    } catch {
      return { ok: false };
    }
  }

  async fetchNowCursor(): Promise<MagpieNowCursorResult> {
    const url = `${this.baseUrl}/v1/magpie/usage/requests?cursor=now&limit=1`;
    const res = await this.requestText(url);
    if (!res.ok) {
      return { ok: false, error: res.error };
    }
    if (res.status < 200 || res.status >= 300) {
      return {
        ok: false,
        error: `Magpie returned HTTP ${res.status} for cursor=now`,
      };
    }
    const parsed = this.parseJsonBestEffort(res.text);
    if (!parsed.ok) {
      return {
        ok: false,
        error: `Invalid JSON from Magpie (HTTP ${res.status})`,
      };
    }
    const page = parsePagePayload(parsed.body);
    if (!page) {
      return { ok: false, error: "Invalid cursor=now response from Magpie" };
    }
    return { ok: true, cursor: page.next_cursor };
  }

  async fetchPage(cursor: string, limit = 500): Promise<MagpieFetchPageResult> {
    const encodedCursor = encodeURIComponent(cursor);
    const boundedLimit = Math.max(1, Math.min(500, Math.round(limit)));
    const url = `${this.baseUrl}/v1/magpie/usage/requests?cursor=${encodedCursor}&limit=${boundedLimit}`;
    const res = await this.requestText(url);
    if (!res.ok) {
      return { kind: "unreachable", error: res.error };
    }

    if (res.status === 410) {
      const parsed = this.parseJsonBestEffort(res.text);
      const details = parsed.ok
        ? extractErrorDetails(parsed.body)
        : { code: null, message: null };
      return {
        kind: "cursor-expired",
        status: 410,
        code: details.code ?? "cursor_expired",
        message: details.message ?? "Magpie cursor expired",
      };
    }

    const parsed = this.parseJsonBestEffort(res.text);
    if (!parsed.ok) {
      return {
        kind: "unreachable",
        error: `Invalid JSON from Magpie (HTTP ${res.status})`,
      };
    }

    if (res.status === 400) {
      const details = extractErrorDetails(parsed.body);
      if (details.code !== null && CURSOR_ERROR_CODES.has(details.code)) {
        return {
          kind: "cursor-expired",
          status: 400,
          code: details.code,
          message: details.message ?? "Magpie cursor invalid or reset",
        };
      }
      return {
        kind: "unreachable",
        error: details.message ?? "Magpie returned HTTP 400",
      };
    }

    if (res.status < 200 || res.status >= 300) {
      return {
        kind: "unreachable",
        error: `Magpie returned HTTP ${res.status}`,
      };
    }

    const page = parsePagePayload(parsed.body);
    if (!page) {
      return {
        kind: "unreachable",
        error: "Invalid change-feed payload from Magpie",
      };
    }

    return { kind: "ok", page };
  }
}
