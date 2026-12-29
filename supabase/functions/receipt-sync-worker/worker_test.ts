import { assertEquals, assertThrows } from "@std/assert";
import {
  buildReceiptProperties,
  handleReceiptSyncRequest,
  resolveReceiptSchema,
  SyncWorkerError,
} from "./worker.ts";

const SECRET = "test-receipt-sync-secret-with-32-bytes";
const DATABASE_ID = "11111111111111111111111111111111";
const PAGE_ID = "22222222222222222222222222222222";
const OWNER_ID = "97000000-0000-4000-8000-000000000001";
const JOB_ID = "97000000-0000-4000-8000-000000000002";
const RECEIPT_ID = "97000000-0000-4000-8000-000000000003";

const database = {
  properties: {
    Amount: { type: "number" },
    Category: { type: "select" },
    Currency: { type: "select" },
    Date: { type: "date" },
    Name: { type: "title" },
    SourceID: { type: "rich_text" },
    "Trip ID": { type: "rich_text" },
    "Object Type": { type: "select" },
    Version: { type: "number" },
  },
};

function job() {
  return {
    attempts: 0,
    databaseRef: DATABASE_ID,
    id: JOB_ID,
    notionOwnerUserId: OWNER_ID,
    notionTripId: "nagoya-local",
    operation: "upsert" as const,
    receipt: {
      address: null,
      amount: 1200,
      category: "food",
      currency: "JPY",
      deletedAt: null,
      id: RECEIPT_ID,
      itemsText: null,
      note: null,
      paymentMethod: "cash",
      recordDate: "2026-04-20",
      recordKind: "expense",
      recordTime: "12:30:00",
      sourceId: "receipt-source-1",
      store: "Nagoya lunch",
      version: 3,
      visibility: "trip",
    },
  };
}

function request(options: { body?: unknown; origin?: string; secret?: string } = {}) {
  const headers = new Headers({
    "Content-Type": "application/json",
    "X-Sync-Worker-Key": options.secret ?? SECRET,
  });
  if (options.origin) headers.set("Origin", options.origin);
  return new Request("https://worker.example.test", {
    body: JSON.stringify(options.body ?? { limit: 10 }),
    headers,
    method: "POST",
  });
}

function dependencies(
  jobs: unknown[],
  fetcher: typeof fetch,
) {
  const finishes: Array<{ name: string; args?: Record<string, unknown> }> = [];
  return {
    dependencies: {
      client: {
        rpc(name: string, args?: Record<string, unknown>) {
          if (name === "claim_receipt_sync_jobs_worker") {
            return Promise.resolve({ data: jobs, error: null });
          }
          finishes.push({ name, args });
          return Promise.resolve({ data: {}, error: null });
        },
      },
      env: {
        brokerKey: "test-edge-broker-key-with-32-bytes-minimum",
        brokerUrl: "https://broker.example.test",
        deploymentId: "edge-test",
        workerSecret: SECRET,
      },
      fetcher,
    },
    finishes,
  };
}

Deno.test("receipt schema requires exact SourceID and TripID properties", () => {
  const schema = resolveReceiptSchema(database);
  const properties = buildReceiptProperties(schema, job());
  assertEquals(properties.SourceID, {
    rich_text: [{ text: { content: "receipt-source-1" } }],
  });
  assertEquals(properties["Trip ID"], {
    rich_text: [{ text: { content: "nagoya-local" } }],
  });
  assertEquals(properties.Name, {
    title: [{ text: { content: "Nagoya lunch" } }],
  });

  assertThrows(
    () => resolveReceiptSchema({ properties: { ...database.properties, "Trip ID": undefined } }),
    SyncWorkerError,
    "TripID property is missing",
  );
});

Deno.test("worker creates one idempotent Notion page and commits verified result", async () => {
  const brokerBodies: Record<string, unknown>[] = [];
  const fixture = dependencies(
    [job()],
    ((_input, init) => {
      const body = JSON.parse(String(init?.body || "{}"));
      brokerBodies.push(body);
      if (body.path === `/databases/${DATABASE_ID}`) {
        return Promise.resolve(Response.json({ ok: true, data: database }));
      }
      if (body.path === `/databases/${DATABASE_ID}/query`) {
        return Promise.resolve(Response.json({ ok: true, data: { results: [], has_more: false } }));
      }
      if (body.path === "/pages") {
        return Promise.resolve(Response.json({ ok: true, data: { id: PAGE_ID } }));
      }
      return Promise.resolve(Response.json({ ok: false }, { status: 500 }));
    }) as typeof fetch,
  );

  const response = await handleReceiptSyncRequest(request(), fixture.dependencies);
  const payload = await response.json();
  assertEquals(response.status, 200);
  assertEquals(payload, {
    claimed: 1,
    failed: 0,
    ok: true,
    outcomeUnknown: 0,
    requestId: payload.requestId,
    succeeded: 1,
  });
  assertEquals(brokerBodies.every((body) => body.internalUserId === OWNER_ID), true);
  assertEquals(brokerBodies.some((body) => body.path === "/pages"), true);
  assertEquals(fixture.finishes.length, 1);
  assertEquals(fixture.finishes[0].args?.p_status, "succeeded");
  assertEquals(fixture.finishes[0].args?.p_notion_page_id, PAGE_ID);
});

Deno.test("duplicate Notion keys fail closed without creating a page", async () => {
  const paths: string[] = [];
  const fixture = dependencies(
    [job()],
    ((_input, init) => {
      const body = JSON.parse(String(init?.body || "{}"));
      paths.push(body.path);
      if (body.path === `/databases/${DATABASE_ID}`) {
        return Promise.resolve(Response.json({ ok: true, data: database }));
      }
      return Promise.resolve(Response.json({
        ok: true,
        data: { results: [{ id: PAGE_ID }, { id: "33333333333333333333333333333333" }] },
      }));
    }) as typeof fetch,
  );

  const response = await handleReceiptSyncRequest(request(), fixture.dependencies);
  const payload = await response.json();
  assertEquals(payload.failed, 1);
  assertEquals(payload.succeeded, 0);
  assertEquals(paths.includes("/pages"), false);
  assertEquals(fixture.finishes[0].args?.p_error_code, "NOTION_DUPLICATE_SOURCE");
});

Deno.test("Notion 429 is terminal for the attempt and never falls back", async () => {
  let calls = 0;
  const fixture = dependencies(
    [job()],
    (() => {
      calls += 1;
      return Promise.resolve(Response.json({ ok: false }, { status: 429 }));
    }) as typeof fetch,
  );

  const response = await handleReceiptSyncRequest(request(), fixture.dependencies);
  const payload = await response.json();
  assertEquals(payload.failed, 1);
  assertEquals(calls, 1);
  assertEquals(fixture.finishes[0].args?.p_error_code, "NOTION_RATE_LIMITED");
});

Deno.test("worker rejects browser and wrong-secret requests before claiming", async () => {
  let claims = 0;
  const fixture = dependencies([], (() => Promise.resolve(Response.json({}))) as typeof fetch);
  fixture.dependencies.client.rpc = () => {
    claims += 1;
    return Promise.resolve({ data: [], error: null });
  };
  const browser = await handleReceiptSyncRequest(
    request({ origin: "https://example.invalid" }),
    fixture.dependencies,
  );
  const unauthorized = await handleReceiptSyncRequest(
    request({ secret: "wrong" }),
    fixture.dependencies,
  );
  assertEquals(browser.status, 403);
  assertEquals(unauthorized.status, 401);
  assertEquals(claims, 0);
});

const field = (plain_text: string) => ({ rich_text: [{ plain_text }] });
const found = {
  id: PAGE_ID,
  parent: { database_id: DATABASE_ID },
  properties: {
    "🔑 SourceID": field(job().receipt.sourceId),
    "Trip ID": field(job().notionTripId),
    "Object Type": { select: { name: "receipt" } },
    Version: { number: 2 },
  },
};
function withPage(query: unknown, receiptJob: unknown = job()) {
  const calls: Array<{ path: string; body: Json; method: string }> = [];
  const fixture = dependencies([receiptJob], (_input, init) => {
    const body = JSON.parse(String(init?.body));
    calls.push(body);
    const data = body.path.endsWith("/query")
      ? query
      : body.path.startsWith("/databases/")
      ? { properties: { ...database.properties, "🔑 SourceID": { type: "rich_text" } } }
      : { id: PAGE_ID };
    return Promise.resolve(Response.json({ ok: true, data }));
  });
  return { ...fixture, calls };
}

type Json = Record<string, unknown>;
function complete(...results: unknown[]) {
  return { results, has_more: false, next_cursor: null };
}

Deno.test("only a proven receipt key can update or archive, including mixed legacy columns", async () => {
  for (const operation of ["upsert", "delete"]) {
    const fixture = withPage(complete(found), { ...job(), operation });
    const response = await handleReceiptSyncRequest(request(), fixture.dependencies);
    assertEquals((await response.json()).succeeded, 1);
    assertEquals(fixture.calls[1].body.filter, {
      and: [{
        or: [
          { property: "SourceID", rich_text: { equals: job().receipt.sourceId } },
          { property: "🔑 SourceID", rich_text: { equals: job().receipt.sourceId } },
        ],
      }, { property: "Trip ID", rich_text: { equals: job().notionTripId } }],
    });
    assertEquals(fixture.calls.length, 3);
    assertEquals(fixture.calls[2].path, "/pages/" + PAGE_ID);
    assertEquals(fixture.calls[2].method, "PATCH");
    assertEquals(fixture.calls[2].body.archived, operation === "delete" ? true : undefined);
    assertEquals(fixture.finishes[0].args?.p_notion_page_id, PAGE_ID);
  }
});

Deno.test("partial, conflicting, foreign, newer or mistyped results never create, update or archive", async () => {
  const copy = (props: Json) => ({ ...found, properties: { ...found.properties, ...props } });
  for (
    const query of [
      null,
      {},
      { results: [] },
      { ...complete(), has_more: true },
      { ...complete(found), next_cursor: "another" },
      complete(null),
      complete({}),
      complete({ ...found, id: "invalid" }),
      complete({ ...found, parent: undefined }),
      complete({ ...found, parent: { database_id: PAGE_ID } }),
      complete({ ...found, archived: true }),
      complete({ ...found, in_trash: true }),
      complete(copy({ "🔑 SourceID": field("Receipt-source-1") })),
      complete(copy({ SourceID: field("different") })),
      complete(copy({ "Trip ID": field("elsewhere") })),
      complete(copy({ "Trip ID": undefined })),
      complete(copy({ Version: { number: 4 } })),
      complete(copy({ "Object Type": { select: { name: "trip" } } })),
    ]
  ) {
    for (const operation of ["upsert", "delete"]) {
      const fixture = withPage(query, { ...job(), operation });
      const response = await handleReceiptSyncRequest(request(), fixture.dependencies);
      assertEquals((await response.json()).failed, 1);
      assertEquals(fixture.calls.length, 2);
      assertEquals(fixture.finishes[0].args?.p_notion_page_id, null);
    }
  }
});

Deno.test("invalid job identities cannot be truncated into another record", async () => {
  for (
    const bad of [
      { ...job(), receiptId: OWNER_ID },
      { ...job(), notionOwnerUserId: OWNER_ID + "-other" },
      { ...job(), notionTripId: "A".repeat(201) },
      ...["__meta_settings__:other", "B".repeat(241), " trimmed "].map((sourceId) => ({
        ...job(),
        receipt: { ...job().receipt, sourceId },
      })),
    ]
  ) {
    const fixture = withPage(complete(found), bad);
    const response = await handleReceiptSyncRequest(request(), fixture.dependencies);
    assertEquals((await response.json()).failed, 1);
    assertEquals(fixture.calls.length, 0);
  }
});

Deno.test("a lost completion acknowledgement is never followed by a failed completion", async () => {
  const fixture = withPage(complete(found));
  const rpc = fixture.dependencies.client.rpc;
  fixture.dependencies.client.rpc = async (name, args) => {
    const result = await rpc(name, args);
    if (name === "finish_receipt_sync_job_worker") throw new Error("lost response");
    return result;
  };
  const response = await handleReceiptSyncRequest(request(), fixture.dependencies);
  const payload = await response.json();
  assertEquals([payload.succeeded, payload.failed, payload.outcomeUnknown], [0, 0, 1]);
  assertEquals(fixture.finishes.map((call) => call.args?.p_status), ["succeeded"]);
});

Deno.test("an unbounded response without Content-Length is cancelled while streaming", async () => {
  let cancelled = false;
  const fixture = dependencies([job()], () =>
    Promise.resolve(
      new Response(
        new ReadableStream({
          pull(controller) {
            controller.enqueue(new Uint8Array(700_000));
          },
          cancel() {
            cancelled = true;
          },
        }),
      ),
    ));
  const response = await handleReceiptSyncRequest(request(), fixture.dependencies);
  assertEquals((await response.json()).failed, 1);
  assertEquals(cancelled, true);
  assertEquals(fixture.finishes[0].args?.p_error_code, "NOTION_RESPONSE_TOO_LARGE");
});
