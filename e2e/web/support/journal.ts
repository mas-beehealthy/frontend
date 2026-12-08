import { expect, type APIRequestContext } from "@playwright/test";

/** Sanitized wire events from the fixture, never raw headers, keys, or bodies. */
export type JournalEntry = {
  method: string;
  path: string;
  query?: Record<string, string>;
  status: number | null;
  outcome: "response" | "dropped";
  sentHeaders: { cookie: boolean; authorization: boolean; idempotencyKey: boolean };
  replay?: { repeatedKey: boolean; identicalBody: boolean | null };
  writes?: { allocations: number; confirmations: number; pantryRows: number };
  committed?: boolean;
  receiptStatus?: string;
  retryAfterMs?: number;
};

export async function readJournal(request: APIRequestContext): Promise<JournalEntry[]> {
  const response = await request.get("/__e2e/requests");
  expect(response.ok(), `GET /__e2e/requests answered HTTP ${response.status()}.`).toBe(true);
  const { requests } = (await response.json()) as { requests: JournalEntry[] };
  expect(Array.isArray(requests), "Journal payload must be { requests: [...] }.").toBe(true);
  return requests.map((entry) => ({
    ...entry,
    path: entry.query ? `${entry.path}?${new URLSearchParams(entry.query)}` : entry.path,
  }));
}

export function requestsMatching(
  requests: readonly JournalEntry[],
  method: string,
  path: string | RegExp,
): JournalEntry[] {
  return requests.filter((entry) =>
    entry.method === method && (typeof path === "string" ? entry.path === path : path.test(entry.path)),
  );
}
