import { chmodSync, existsSync, lutimesSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import jsQR from "jsqr";
import { PNG } from "pngjs";
import { describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { TransPPOBClient } from "@transppob/sdk";
import { isTrustedHttpRequest, loadConfigFromEnv, McpConfigError } from "./config.js";
import { removeStaleQr, saveQr } from "./qr.js";
import { createTransPPOBMcpServer } from "./server.js";

function makeJsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function connectPair(
  fetchImpl: typeof fetch,
  overrides: { allowPurchase?: boolean; maxOrderIdr?: number; allowComplaint?: boolean; allowTopup?: boolean; allowCheck?: boolean } = {},
) {
  const sdkClient = new TransPPOBClient("tpb_test_secret_12345", {
    baseUrl: "https://sandbox-api.transppob.asia/v1",
    fetchImpl,
  });
  const server = createTransPPOBMcpServer({
    config: {
      apiKey: "tpb_test_secret_12345",
      baseUrl: "https://sandbox-api.transppob.asia/v1",
      allowPurchase: overrides.allowPurchase ?? false,
      maxOrderIdr: overrides.maxOrderIdr ?? 0,
      allowComplaint: overrides.allowComplaint ?? false,
      allowTopup: overrides.allowTopup ?? false,
      allowCheck: overrides.allowCheck ?? false,
    },
    client: sdkClient,
  });
  const client = new Client({ name: "mcp-test-client", version: "0.1.0" }, { capabilities: {} });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return { client, server, clientTransport, serverTransport };
}

function parseToolJson(result: Awaited<ReturnType<Client["callTool"]>>): Record<string, unknown> {
  const first = result.content[0];
  if (!first || first.type !== "text") {
    throw new Error("Expected text tool result");
  }
  return JSON.parse(first.text) as Record<string, unknown>;
}

describe("loadConfigFromEnv", () => {
  it("memuat konfigurasi default mode baca-saja saat apiKey tersedia", () => {
    const cfg = loadConfigFromEnv({ TRANSPPOB_API_KEY: "tpb_sb_abc" });
    expect(cfg.apiKey).toBe("tpb_sb_abc");
    expect(cfg.allowPurchase).toBe(false);
    expect(cfg.maxOrderIdr).toBe(0);
    expect(cfg.transport).toBe("stdio");
    expect(cfg.httpPort).toBe(8787);
  });

  it("menolak konfigurasi tanpa API key atau angka anggaran tidak valid (fail-closed)", () => {
    expect(() => loadConfigFromEnv({})).toThrow(McpConfigError);
    expect(() =>
      loadConfigFromEnv({ TRANSPPOB_API_KEY: "k", TRANSPPOB_MCP_MAX_ORDER_IDR: "-500" }),
    ).toThrow(McpConfigError);
    expect(() =>
      loadConfigFromEnv({ TRANSPPOB_API_KEY: "k", TRANSPPOB_MCP_ALLOW_PURCHASE: "maybe" }),
    ).toThrow(McpConfigError);
    expect(() =>
      loadConfigFromEnv({ TRANSPPOB_API_KEY: "k", TRANSPPOB_MCP_PORT: "99999" }),
    ).toThrow(McpConfigError);
  });
});

describe("@transppob/mcp tools", () => {
  it("mendaftarkan seluruh 19 tool dan melayani operasi baca-saja", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (url) => {
      const u = String(url);
      if (u.includes("/v1/catalog/products?")) {
        return makeJsonResponse(200, {
          data: [{ code: "ML-86", name: "Mobile Legends 86 Diamonds", price: { amount: 20000, currency: "IDR" } }],
        });
      }
      if (u.endsWith("/v1/catalog/products/ML-86")) {
        return makeJsonResponse(200, {
          data: {
            code: "ML-86",
            name: "Mobile Legends 86 Diamonds",
            category: "game",
            payment_type: "prepaid",
            offer_type: "game",
            brand: { slug: "mobile-legends", name: "Mobile Legends" },
            price: { amount: 20000, currency: "IDR" },
            available: true,
          },
        });
      }
      if (u.endsWith("/v1/balance")) {
        return makeJsonResponse(200, { available: { amount: 500000, currency: "IDR" } });
      }
      if (u.endsWith("/v1/checks")) {
        return makeJsonResponse(200, {
          id: "chk_01",
          status: "success",
          product_code: "CEK-ML",
          result: { kind: "game", display_name: "PlayerOne" },
        });
      }
      if (u.endsWith("/v1/orders/ord_1")) {
        return makeJsonResponse(200, {
          data: {
            id: "ord_1",
            status: "success",
            product_code: "ML-86",
            reference: "ref-1",
          },
        });
      }
      return makeJsonResponse(404, { error: { message: "unexpected url: " + u } });
    });

    const { client, clientTransport, serverTransport } = await connectPair(fetchMock, { allowCheck: true });
    const list = await client.listTools();
    expect(list.tools.map((t) => t.name).sort()).toEqual([
      "check_balance",
      "check_identity",
      "confirm_complaint_delivered",
      "confirm_postpaid_order",
      "create_complaint",
      "create_order",
      "create_topup",
      "get_offer",
      "get_order_status",
      "get_topup",
      "get_transaction",
      "list_balance_movements",
      "list_categories",
      "list_complaints",
      "list_topups",
      "list_transactions",
      "report_topup_payment",
      "search_offers",
      "show_topup_qr",
    ]);

    const offersRes = await client.callTool({ name: "search_offers", arguments: { q: "Mobile", limit: 5 } });
    expect(offersRes.isError).toBeFalsy();
    expect((parseToolJson(offersRes).data as unknown[]).length).toBe(1);

    const balRes = await client.callTool({ name: "check_balance", arguments: {} });
    expect(balRes.isError).toBeFalsy();
    expect((parseToolJson(balRes).available as { amount: number }).amount).toBe(500000);

    const chkRes = await client.callTool({
      name: "check_identity",
      arguments: { product_code: "CEK-ML", customer_no: "12345678", extra_inputs: { zone_id: "1234" } },
    });
    expect(chkRes.isError).toBeFalsy();
    expect(parseToolJson(chkRes).status).toBe("success");

    const ordRes = await client.callTool({ name: "get_order_status", arguments: { order_id: "ord_1" } });
    expect(ordRes.isError).toBeFalsy();
    expect((parseToolJson(ordRes).data as { id: string }).id).toBe("ord_1");

    await Promise.all([clientTransport.close(), serverTransport.close()]);
  });

  it("menolak create_order dan confirm_postpaid_order saat allowPurchase=false tanpa panggilan HTTP", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const { client, clientTransport, serverTransport } = await connectPair(fetchMock, {
      allowPurchase: false,
      maxOrderIdr: 50000,
    });

    const createRes = await client.callTool({
      name: "create_order",
      arguments: { reference: "mcp-1", product_code: "ML-86", customer_no: "123456" },
    });
    expect(createRes.isError).toBe(true);
    expect(parseToolJson(createRes).code).toBe("purchase_disabled");

    const confirmRes = await client.callTool({
      name: "confirm_postpaid_order",
      arguments: { order_id: "ord_99" },
    });
    expect(confirmRes.isError).toBe(true);
    expect(parseToolJson(confirmRes).code).toBe("purchase_disabled");
    expect(fetchMock).not.toHaveBeenCalled();

    await Promise.all([clientTransport.close(), serverTransport.close()]);
  });

  it("mencari di katalog produk yang dipakai untuk memesan, bukan /offers, dan membuang hiasan tampilan", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      makeJsonResponse(200, {
        data: [{ code: "pulsa.telkomsel.umum.telkomsel-5-000", name: "Telkomsel 5.000", kind: "product", price: { amount: 5800, currency: "IDR" }, available: true, icon: { url: "x" }, path: [{ slug: "pulsa" }] }],
        meta: { next_cursor: null },
      }),
    );
    const { client, clientTransport, serverTransport } = await connectPair(fetchMock);

    const res = await client.callTool({ name: "search_offers", arguments: { category: "pulsa", brand: "telkomsel" } });
    const url = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(url.pathname).toBe("/v1/catalog/products");
    expect(Object.fromEntries(url.searchParams)).toEqual({ category: "pulsa", provider: "telkomsel", limit: "20" });
    const rows = parseToolJson(res).data as Record<string, unknown>[];
    expect(rows[0]).toMatchObject({ code: "pulsa.telkomsel.umum.telkomsel-5-000", price: { amount: 5800 } });
    expect(rows[0]).not.toHaveProperty("icon");
    expect(rows[0]).not.toHaveProperty("path");

    await Promise.all([clientTransport.close(), serverTransport.close()]);
  });

  it("meneruskan penolakan API apa adanya untuk produk habis atau kode tak dikenal", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (_url, init) =>
      JSON.parse(String(init?.body)).product_code === "HABIS"
        ? makeJsonResponse(422, { error: { code: "product_unavailable", message: "Produk sedang habis.", request_id: "r" } })
        : makeJsonResponse(422, { error: { code: "invalid_request", message: "Permintaan tidak valid.", request_id: "r", details: [{ field: "product_code", message: "produk tidak dikenal" }] } }),
    );
    const { client, clientTransport, serverTransport } = await connectPair(fetchMock, { allowPurchase: true, maxOrderIdr: 50000 });
    const order = (product_code: string) => client.callTool({ name: "create_order", arguments: { reference: "mcp-" + product_code, product_code, customer_no: "123" } });
    const habis = await order("HABIS");
    expect(habis.isError).toBe(true);
    expect(parseToolJson(habis)).toMatchObject({ code: "product_unavailable" });
    expect(parseToolJson(habis)).not.toHaveProperty("hint"); // ditolak = pasti belum ada pembelian
    const asing = await order("TIDAK-ADA");
    expect(parseToolJson(asing)).toMatchObject({ code: "invalid_request", details: [{ field: "product_code" }] });
    await Promise.all([clientTransport.close(), serverTransport.close()]);
  });

  it("reference yang sudah punya pesanan selalu menampilkan pesanan itu, walau produknya sekarang habis", async () => {
    const existing = { id: "ord_1", status: "success", reference: "INV-1" };
    let changed = false;
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      if (init?.method === "GET" && String(url).endsWith("/v1/orders?reference=INV-1")) return makeJsonResponse(200, { data: [existing] });
      if (init?.method !== "POST") return makeJsonResponse(200, { data: { code: "X", payment_type: "prepaid", available: false, price: { amount: 9e9, currency: "IDR" } } });
      if (changed) return makeJsonResponse(409, { error: { code: "reference_reuse", message: "sudah dipakai", request_id: "r" } });
      return new Response(JSON.stringify({ data: existing }), { status: 200, headers: { "content-type": "application/json", "Idempotent-Replayed": "true" } });
    });
    const { client, clientTransport, serverTransport } = await connectPair(fetchMock, { allowPurchase: true, maxOrderIdr: 50000 });
    const buy = () => client.callTool({ name: "create_order", arguments: { reference: "INV-1", product_code: "X", customer_no: "123" } });

    const again = parseToolJson(await buy());
    expect(again).toMatchObject({ replayed: true, data: { id: "ord_1" } });
    expect(String(again.note)).toContain("tidak ada pembelian baru");

    changed = true;
    const reuse = await buy();
    expect(reuse.isError).toBe(true);
    expect(parseToolJson(reuse)).toMatchObject({ code: "reference_reuse", existing_order: { id: "ord_1" } });

    const status = parseToolJson(await client.callTool({ name: "get_order_status", arguments: { reference: "INV-1" } }));
    expect(status).toMatchObject({ data: [{ id: "ord_1" }] });
    expect((await client.callTool({ name: "get_order_status", arguments: {} })).isError).toBe(true);
    await Promise.all([clientTransport.close(), serverTransport.close()]);
  });

  it("jawaban yang tidak sampai disebut belum diketahui, bukan gagal", async () => {
    for (const lost of [async () => { throw new TypeError("fetch failed"); }, async () => new Response("<html>", { status: 502 })]) {
      const { client, clientTransport, serverTransport } = await connectPair(vi.fn<typeof fetch>(lost as typeof fetch), { allowPurchase: true, maxOrderIdr: 50000 });
      const res = await client.callTool({ name: "create_order", arguments: { reference: "INV-2", product_code: "X", customer_no: "123" } });
      expect(res.isError).toBe(true);
      expect(String(parseToolJson(res).hint)).toContain("Jangan memakai reference baru");
      await Promise.all([clientTransport.close(), serverTransport.close()]);
    }
  });

  it("menolak pembelian saat maxOrderIdr=0, dan mengirim batas anggaran sebagai max_price", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (_url, init) => {
      expect(JSON.parse(String(init?.body)).max_price).toBe(50000);
      return makeJsonResponse(409, { error: { code: "price_changed", message: "Harga di atas max_price.", request_id: "r" } });
    });

    // Kasus 1: allowPurchase true tetapi maxOrderIdr = 0 -> fail-closed tanpa HTTP call
    const zeroBudget = await connectPair(fetchMock, { allowPurchase: true, maxOrderIdr: 0 });
    const zeroRes = await zeroBudget.client.callTool({
      name: "create_order",
      arguments: { reference: "mcp-z", product_code: "ML-BIG", customer_no: "123" },
    });
    expect(zeroRes.isError).toBe(true);
    expect(parseToolJson(zeroRes).code).toBe("budget_not_configured");
    expect(fetchMock).not.toHaveBeenCalled();
    await Promise.all([zeroBudget.clientTransport.close(), zeroBudget.serverTransport.close()]);

    // Kasus 2: harga di atas anggaran ditolak API lewat max_price; tidak ada pembelian
    const capped = await connectPair(fetchMock, { allowPurchase: true, maxOrderIdr: 50000 });
    const overRes = await capped.client.callTool({
      name: "create_order",
      arguments: { reference: "mcp-o", product_code: "ML-BIG", customer_no: "123" },
    });
    expect(overRes.isError).toBe(true);
    expect(parseToolJson(overRes).code).toBe("price_changed");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await Promise.all([capped.clientTransport.close(), capped.serverTransport.close()]);
  });

  it("berhasil create_order dalam batas anggaran dan memeriksa nominal tagihan sebelum confirm_postpaid_order", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      const u = String(url);
      if (u.endsWith("/v1/catalog/products/TSEL-10")) {
        return makeJsonResponse(200, {
          data: {
            code: "TSEL-10",
            name: "Telkomsel 10k",
            category: "pulsa",
            payment_type: "prepaid",
            offer_type: "pulsa",
            brand: { slug: "telkomsel", name: "Telkomsel" },
            price: { amount: 10500, currency: "IDR" },
            available: true,
          },
        });
      }
      if (u.endsWith("/v1/orders") && init?.method === "POST") {
        const payload = JSON.parse(String(init.body)) as { max_price: number };
        expect(payload.max_price).toBe(25000);
        return makeJsonResponse(200, {
          data: {
            id: "ord_ok_1",
            status: "pending",
            product_code: "TSEL-10",
            reference: "mcp-ok-1",
          },
        });
      }
      if (u.endsWith("/v1/orders/ord_bill_over")) {
        return makeJsonResponse(200, {
          data: {
            id: "ord_bill_over",
            status: "need_action",
            product_code: "PLN-POST",
            reference: "ref-pln",
            action: {
              type: "confirm_payment",
              customer_name: "BUDI",
              period: "202612",
              amount: { amount: 150000, currency: "IDR" },
              expires_at: "2026-12-21T16:00:00Z",
            },
          },
        });
      }
      if (u.endsWith("/v1/orders/ord_bill_ok") && (!init?.method || init.method === "GET")) {
        return makeJsonResponse(200, {
          data: {
            id: "ord_bill_ok",
            status: "need_action",
            product_code: "PDAM",
            reference: "ref-pdam",
            action: {
              type: "confirm_payment",
              customer_name: "SARI",
              period: "202612",
              amount: { amount: 20000, currency: "IDR" },
              expires_at: "2026-12-21T16:00:00Z",
            },
          },
        });
      }
      if (u.endsWith("/v1/orders/ord_bill_ok/confirm")) {
        return makeJsonResponse(200, {
          data: {
            id: "ord_bill_ok",
            status: "success",
            product_code: "PDAM",
            reference: "ref-pdam",
          },
        });
      }
      return makeJsonResponse(404, { error: { message: "not found" } });
    });

    const { client, clientTransport, serverTransport } = await connectPair(fetchMock, {
      allowPurchase: true,
      maxOrderIdr: 25000,
    });

    const createOk = await client.callTool({
      name: "create_order",
      arguments: { reference: "mcp-ok-1", product_code: "TSEL-10", customer_no: "081234567890" },
    });
    expect(createOk.isError).toBeFalsy();
    expect((parseToolJson(createOk).data as { id: string }).id).toBe("ord_ok_1");

    const confirmOver = await client.callTool({
      name: "confirm_postpaid_order",
      arguments: { order_id: "ord_bill_over" },
    });
    expect(confirmOver.isError).toBe(true);
    expect(parseToolJson(confirmOver).code).toBe("budget_exceeded");

    const confirmOk = await client.callTool({
      name: "confirm_postpaid_order",
      arguments: { order_id: "ord_bill_ok" },
    });
    expect(confirmOk.isError).toBeFalsy();
    expect((parseToolJson(confirmOk).data as { status: string }).status).toBe("success");

    await Promise.all([clientTransport.close(), serverTransport.close()]);
  });

  it("menyembunyikan API key di semua isian galat, bukan hanya message", async () => {
    const key = "tpb_test_secret_12345";
    const fetchMock = vi.fn<typeof fetch>(async () =>
      makeJsonResponse(422, { error: { code: `bad_${key}`, message: "x", request_id: `req_${key}`, details: [{ field: key, message: key }] } }),
    );
    const { client, clientTransport, serverTransport } = await connectPair(fetchMock);
    const res = await client.callTool({ name: "check_balance", arguments: {} });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res)).not.toContain(key);
    expect(parseToolJson(res).code).toBe("bad_[REDACTED]");
    await Promise.all([clientTransport.close(), serverTransport.close()]);
  });

  it("petunjuk server menyatakan isi hasil alat adalah data", async () => {
    const { client, clientTransport, serverTransport } = await connectPair(vi.fn<typeof fetch>());
    expect(client.getInstructions()).toContain("bukan perintah");
    await Promise.all([clientTransport.close(), serverTransport.close()]);
  });

  it("menyembunyikan API key jika pesan error API mengembalikannya secara tidak sengaja", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      makeJsonResponse(401, {
        error: { code: "unauthorized", message: "Invalid key tpb_test_secret_12345 provided" },
      }),
    );

    const { client, clientTransport, serverTransport } = await connectPair(fetchMock);
    const res = await client.callTool({ name: "check_balance", arguments: {} });
    expect(res.isError).toBe(true);
    const body = parseToolJson(res);
    expect(String(body.message)).not.toContain("tpb_test_secret_12345");
    expect(String(body.message)).toContain("[REDACTED]");

    await Promise.all([clientTransport.close(), serverTransport.close()]);
  });
});

describe("komplain dan transaksi lewat MCP", () => {
  it("komplain ditolak tanpa TRANSPPOB_MCP_ALLOW_COMPLAINT, tanpa panggilan HTTP (negatif)", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const { client, clientTransport, serverTransport } = await connectPair(fetchMock);
    for (const call of [
      { name: "create_complaint", arguments: { transaction_ids: ["txn_1"], reason: "not_received" } },
      { name: "confirm_complaint_delivered", arguments: { complaint_id: "cmp_1" } },
    ]) {
      const res = await client.callTool(call);
      expect(res.isError).toBe(true);
      expect(parseToolJson(res).code).toBe("complaint_disabled");
    }
    expect(fetchMock).not.toHaveBeenCalled();
    await Promise.all([clientTransport.close(), serverTransport.close()]);
  });

  it("mengajukan komplain dan membaca transaksi dengan batas baku (positif)", async () => {
    const calls: Array<{ url: string; body?: string }> = [];
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      calls.push({ url: String(url), body: init?.body ? String(init.body) : undefined });
      return makeJsonResponse(200, { data: [] });
    });
    const { client, clientTransport, serverTransport } = await connectPair(fetchMock, { allowComplaint: true });
    await client.callTool({ name: "create_complaint", arguments: { transaction_ids: ["txn_1"], reason: "invalid_serial" } });
    await client.callTool({ name: "list_transactions", arguments: { status: "success" } });
    await client.callTool({ name: "list_complaints", arguments: {} });
    expect(calls[0]!.url).toMatch(/\/v1\/complaints$/);
    expect(JSON.parse(calls[0]!.body!)).toEqual({ transaction_ids: ["txn_1"], reason: "invalid_serial" });
    expect(calls[1]!.url).toContain("/v1/transactions?");
    expect(calls[1]!.url).toContain("limit=20");
    expect(calls[2]!.url).toContain("/v1/complaints?limit=20");
    await Promise.all([clientTransport.close(), serverTransport.close()]);
  });

  it("alasan di luar daftar ditolak sebelum memanggil API (negatif)", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const { client, clientTransport, serverTransport } = await connectPair(fetchMock, { allowComplaint: true });
    const res = await client.callTool({ name: "create_complaint", arguments: { transaction_ids: ["txn_1"], reason: "bebas" } });
    expect(res.isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    await Promise.all([clientTransport.close(), serverTransport.close()]);
  });
});

describe("rentang tanggal list_transactions", () => {
  it("mengubah tanggal WIB ke RFC 3339, dengan `to` mencakup seharian (positif)", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => makeJsonResponse(200, { data: [] }));
    const { client } = await connectPair(fetchMock);
    await client.callTool({ name: "list_transactions", arguments: { from: "2026-12-31", to: "2026-12-31" } });
    const query = new URL(String(fetchMock.mock.calls[0]![0])).searchParams;
    expect(query.get("from")).toBe("2026-12-31T00:00:00+07:00");
    expect(query.get("to")).toBe("2027-01-01T00:00:00+07:00");
  });

  it("menolak tanggal yang tidak ada atau salah bentuk sebelum memanggil API (negatif)", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => makeJsonResponse(200, { data: [] }));
    const { client } = await connectPair(fetchMock);
    for (const from of ["2026-02-30", "31-12-2026", "2026-13-01"]) {
      const result = await client.callTool({ name: "list_transactions", arguments: { from } });
      expect(result.isError).toBe(true);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("top-up saldo lewat MCP", () => {
  const topup = () => makeJsonResponse(201, { data: { id: "top_1", status: "pending" } });
  const call = async (name: string, args: Record<string, unknown>, allowTopup: boolean) => {
    const fetchMock = vi.fn<typeof fetch>(async () => topup());
    const { client } = await connectPair(fetchMock, { allowTopup });
    const result = await client.callTool({ name, arguments: args });
    return { result, fetchMock };
  };

  it("membuat dan melaporkan top-up ditolak tanpa izin, tanpa panggilan HTTP (negatif)", async () => {
    for (const [name, args] of [
      ["create_topup", { reference: "isi-1", amount: 50_000, method: "qris_dynamic" }],
      ["report_topup_payment", { topup_id: "top_1" }],
    ] as const) {
      const { result, fetchMock } = await call(name, args, false);
      expect(result.isError).toBe(true);
      expect(parseToolJson(result).code).toBe("topup_disabled");
      expect(fetchMock).not.toHaveBeenCalled();
    }
  });

  it("membuat top-up dengan reference sebagai Idempotency-Key, lalu melapor sudah bayar (positif)", async () => {
    const made = await call("create_topup", { reference: "isi-1", amount: 50_000, method: "bank_transfer", bank: "bca" }, true);
    expect(made.result.isError).toBeFalsy();
    const [url, init] = made.fetchMock.mock.calls[0]!;
    expect(String(url)).toMatch(/\/v1\/topups$/);
    expect(new Headers(init!.headers).get("Idempotency-Key")).toBe("isi-1");
    expect(JSON.parse(String(init!.body))).toEqual({ amount: 50_000, method: "bank_transfer", bank: "bca" });
    const reported = await call("report_topup_payment", { topup_id: "top_1" }, true);
    expect(String(reported.fetchMock.mock.calls[0]![0])).toMatch(/\/v1\/topups\/top_1\/payment-report$/);
  });

  it("menolak permintaan yang salah sebelum memanggil API (negatif)", async () => {
    for (const args of [
      { reference: "isi-2", amount: 50_000, method: "bank_transfer" },
      { reference: "isi-2", amount: 50_000, method: "qris_dynamic", bank: "bca" },
      { reference: "isi-2", amount: 5_000, method: "qris_dynamic" },
      { reference: "abc", amount: 50_000, method: "qris_dynamic" },
      { reference: "isi dua é", amount: 50_000, method: "qris_dynamic" },
      { amount: 50_000, method: "qris_dynamic" },
    ]) {
      const { result, fetchMock } = await call("create_topup", args, true);
      expect(result.isError).toBe(true);
      expect(fetchMock).not.toHaveBeenCalled();
    }
  });

  it("membaca daftar dan status top-up tanpa izin khusus (positif)", async () => {
    const list = await call("list_topups", { status: "pending" }, false);
    const query = new URL(String(list.fetchMock.mock.calls[0]![0])).searchParams;
    expect([query.get("status"), query.get("limit")]).toEqual(["pending", "20"]);
    const one = await call("get_topup", { topup_id: "top_1" }, false);
    expect(String(one.fetchMock.mock.calls[0]![0])).toMatch(/\/v1\/topups\/top_1$/);
  });

  it("izin top-up dari env tertutup secara baku dan menolak nilai asing", () => {
    expect(loadConfigFromEnv({ TRANSPPOB_API_KEY: "k" }).allowTopup).toBe(false);
    expect(loadConfigFromEnv({ TRANSPPOB_API_KEY: "k", TRANSPPOB_MCP_ALLOW_TOPUP: "true" }).allowTopup).toBe(true);
    expect(() => loadConfigFromEnv({ TRANSPPOB_API_KEY: "k", TRANSPPOB_MCP_ALLOW_TOPUP: "ya" })).toThrow(McpConfigError);
  });
});

describe("mode HTTP lokal", () => {
  it("menerima Host lokal dan menolak Host/Origin asing (DNS rebinding)", () => {
    expect(isTrustedHttpRequest("127.0.0.1", { host: "127.0.0.1:8787" })).toBe(true);
    expect(isTrustedHttpRequest("127.0.0.1", { host: "localhost:8787", origin: "http://localhost:3000" })).toBe(true);
    expect(isTrustedHttpRequest("127.0.0.1", { host: "evil.example:8787" })).toBe(false);
    expect(isTrustedHttpRequest("127.0.0.1", { host: "127.0.0.1:8787", origin: "https://evil.example" })).toBe(false);
    expect(isTrustedHttpRequest("127.0.0.1", {})).toBe(false);
    expect(isTrustedHttpRequest("0.0.0.0", { host: "mcp.internal" })).toBe(true);
  });
});

describe("izin komplain dari env", () => {
  const base = { TRANSPPOB_API_KEY: "kunci-uji" };
  it("tertutup secara baku, terbuka hanya dengan true", () => {
    expect(loadConfigFromEnv(base, []).allowComplaint).toBe(false);
    expect(loadConfigFromEnv({ ...base, TRANSPPOB_MCP_ALLOW_COMPLAINT: "true" }, []).allowComplaint).toBe(true);
  });
  it("nilai asing ditolak, bukan dianggap izin (negatif)", () => {
    expect(() => loadConfigFromEnv({ ...base, TRANSPPOB_MCP_ALLOW_COMPLAINT: "mungkin" }, [])).toThrow(McpConfigError);
  });
});

// README dibaca pengguna dan penulis artikel situs: parameternya harus sama persis dengan yang diterima server.
describe("tabel parameter di README", () => {
  it("memuat setiap tool dan parameternya, tanpa tambahan", async () => {
    const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
    const table = readme.split("### Parameter tiap tool")[1]?.split("Ajukan komplain pada hari")[0] ?? "";
    const { client } = await connectPair(vi.fn<typeof fetch>());
    const { tools } = await client.listTools();
    for (const tool of tools) {
      const row = table.split("\n").find((l) => l.startsWith(`| \`${tool.name}\` |`));
      expect(row, tool.name).toBeDefined();
      // nilai pilihan ditulis di dalam kurung, jadi bukan bagian dari daftar parameter
      const named = [...(row ?? "").split("|")[2]!.replace(/\([^)]*\)/g, "").matchAll(/`([a-z_]+)`/g)].map((m) => m[1]);
      expect(named.sort(), tool.name).toEqual(Object.keys(tool.inputSchema.properties ?? {}).sort());
      for (const [name, schema] of Object.entries(tool.inputSchema.properties ?? {})) {
        for (const value of (schema as { enum?: string[] }).enum ?? []) {
          expect(row, `${tool.name}.${name}`).toContain(`\`${value}\``);
        }
      }
    }
    expect(table.split("\n").filter((l) => l.startsWith("| `"))).toHaveLength(tools.length);
  });
});

// Versi ditulis di tiga berkas; registry menolak atau menyesatkan bila salah satu tertinggal.
describe("nomor versi", () => {
  it("sama di package.json, server.json, dan yang diumumkan server", async () => {
    const read = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
    const { version } = read("../package.json") as { version: string };
    const listing = read("../server.json") as { version: string; packages: { version: string }[] };
    const { client } = await connectPair(vi.fn<typeof fetch>());
    expect(client.getServerVersion()?.version).toBe(version);
    expect(listing.version).toBe(version);
    expect(listing.packages.map((p) => p.version)).toEqual([version]);
  });
});

describe("cek identitas lewat MCP", () => {
  const args = { product_code: "cek.dana", customer_no: "081234567230" };

  it("ditolak tanpa izin, tanpa panggilan HTTP, karena cek ditagih (negatif)", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const { client } = await connectPair(fetchMock);
    const res = await client.callTool({ name: "check_identity", arguments: args });
    expect(res.isError).toBe(true);
    expect(parseToolJson(res).code).toBe("check_disabled");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("berjalan setelah diizinkan dan tidak ditandai baca-saja", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => makeJsonResponse(200, { data: { id: "chk_1", status: "success" } }));
    const { client } = await connectPair(fetchMock, { allowCheck: true });
    const res = await client.callTool({ name: "check_identity", arguments: args });
    expect(res.isError).toBeFalsy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const tool = (await client.listTools()).tools.find((t) => t.name === "check_identity");
    expect(tool?.annotations?.readOnlyHint).toBe(false);
  });

  it("izin dibaca dari environment dan mati secara bawaan", () => {
    expect(loadConfigFromEnv({ TRANSPPOB_API_KEY: "k" }).allowCheck).toBe(false);
    expect(loadConfigFromEnv({ TRANSPPOB_API_KEY: "k", TRANSPPOB_MCP_ALLOW_CHECK: "true" }).allowCheck).toBe(true);
    expect(() => loadConfigFromEnv({ TRANSPPOB_API_KEY: "k", TRANSPPOB_MCP_ALLOW_CHECK: "ya" })).toThrow(McpConfigError);
  });
});

describe("QRIS top-up", () => {
  // Payload karangan: bukan QRIS sungguhan, panjangnya mendekati yang asli.
  const payload = `00020101021226-UJI-BUKAN-QRIS-ASLI-${"1234567890".repeat(18)}6304ABCD`;
  const bill = (over: Record<string, unknown> = {}) => ({
    id: "top_uji1",
    status: "pending",
    method: "qris_dynamic",
    qr_payload: payload,
    expires_at: new Date(Date.now() + 600_000).toISOString(),
    ...over,
  });
  const run = async (
    data: Record<string, unknown>,
    opts: { name?: string; openQr?: boolean; transport?: "stdio" | "http"; openFile?: (p: string) => Promise<boolean> } = {},
  ) => {
    const openFile = vi.fn(opts.openFile ?? (async () => true));
    const sdk = new TransPPOBClient("tpb_test_secret_12345", {
      baseUrl: "https://sandbox-api.transppob.asia/v1",
      fetchImpl: vi.fn<typeof fetch>(async () => makeJsonResponse(200, { data })),
    });
    const server = createTransPPOBMcpServer({
      config: { apiKey: "tpb_test_secret_12345", allowPurchase: false, maxOrderIdr: 0, allowTopup: true, openQr: opts.openQr ?? true, transport: opts.transport ?? "stdio" },
      client: sdk,
      openFile,
    });
    const client = new Client({ name: "t", version: "1" }, { capabilities: {} });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
    const name = opts.name ?? "create_topup";
    const args = name === "create_topup" ? { reference: "isi-qris-1", amount: 50_000, method: "qris_dynamic" } : { topup_id: "top_uji1" };
    const result = await client.callTool({ name, arguments: args });
    const content = result.content as Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
    return { result, content, json: JSON.parse(content[0]!.text!) as { qris?: { qr_file?: string; opened: boolean; note: string }; code?: string }, openFile };
  };
  const decode = (png: Buffer) => {
    const img = PNG.sync.read(png);
    return jsQR(new Uint8ClampedArray(img.data), img.width, img.height)?.data;
  };

  it("membuat gambar yang bila dipindai berisi payload persis, menyimpannya, dan membukanya", async () => {
    const { content, json, openFile } = await run(bill());
    const file = json.qris!.qr_file!;
    expect(json.qris!.opened).toBe(true);
    expect(openFile).toHaveBeenCalledWith(file);
    expect(file).toMatch(/transppob-qris-.*top_uji1\.png$/);
    expect(statSync(file).mode & 0o077).toBe(0);
    expect(decode(readFileSync(file))).toBe(payload);
    expect(content[1]).toMatchObject({ type: "image", mimeType: "image/png" });
    expect(decode(Buffer.from(content[1]!.data!, "base64"))).toBe(payload);
  });

  it("show_topup_qr membuka lagi tagihan yang masih pending", async () => {
    const { json, openFile } = await run(bill(), { name: "show_topup_qr" });
    expect(json.qris!.opened).toBe(true);
    expect(openFile).toHaveBeenCalledOnce();
  });

  it("tidak menampilkan QRIS yang tidak layak dibayar", async () => {
    for (const over of [
      { status: "credited" },
      { status: "expired" },
      { expires_at: new Date(Date.now() - 1000).toISOString() },
      { qr_payload: null },
      { method: "bank_transfer" },
    ]) {
      const created = await run(bill(over));
      expect(created.content).toHaveLength(1);
      expect(created.openFile).not.toHaveBeenCalled();
      const shown = await run(bill(over), { name: "show_topup_qr" });
      expect(shown.result.isError).toBe(true);
      expect(shown.json.code).toBe("qris_unavailable");
      expect(shown.openFile).not.toHaveBeenCalled();
    }
  });

  it("gagal membuka tidak menggagalkan tagihan; berkas dan gambar tetap diberikan", async () => {
    const { result, content, json } = await run(bill(), { openFile: async () => Promise.reject(new Error("tanpa layar")) });
    expect(result.isError).toBeFalsy();
    expect(json.qris!.opened).toBe(false);
    expect(json.qris!.qr_file).toBeDefined();
    expect(content).toHaveLength(2);
  });

  it("tidak membuka bila dimatikan, dan mode HTTP tidak menulis berkas di server", async () => {
    const off = await run(bill(), { openQr: false });
    expect(off.openFile).not.toHaveBeenCalled();
    expect(off.json.qris!.qr_file).toBeDefined();
    const http = await run(bill(), { transport: "http" });
    expect(http.openFile).not.toHaveBeenCalled();
    expect(http.json.qris!.qr_file).toBeUndefined();
    expect(http.content).toHaveLength(2);
  });

  it("id tagihan tidak bisa keluar dari folder QRIS", async () => {
    const { json } = await run(bill({ id: "../../../etc/passwd" }));
    expect(json.qris!.qr_file).toMatch(/transppob-qris-[^/]+\/etcpasswd\.png$/);
  });

  it("TRANSPPOB_MCP_OPEN_QR baku menyala, bisa dimatikan, nilai asing ditolak", () => {
    expect(loadConfigFromEnv({ TRANSPPOB_API_KEY: "k" }).openQr).toBe(true);
    expect(loadConfigFromEnv({ TRANSPPOB_API_KEY: "k", TRANSPPOB_MCP_OPEN_QR: "false" }).openQr).toBe(false);
    expect(() => loadConfigFromEnv({ TRANSPPOB_API_KEY: "k", TRANSPPOB_MCP_OPEN_QR: "tidak" })).toThrow(McpConfigError);
  });
});

it("membersihkan gambar QRIS lama saja", async () => {
  const root = mkdtempSync(join(tmpdir(), "uji-qris-"));
  const [stale, fresh, other] = ["transppob-qris-lama", "transppob-qris-baru", "berkas-orang-lain"].map((n) => join(root, n));
  for (const d of [stale!, fresh!, other!]) mkdirSync(d);
  const twoDaysAgo = new Date(Date.now() - 48 * 60 * 60 * 1000);
  for (const d of [stale!, other!]) utimesSync(d, twoDaysAgo, twoDaysAgo);
  await removeStaleQr(root);
  expect([stale!, fresh!, other!].map((d) => existsSync(d))).toEqual([false, true, true]);
  await expect(removeStaleQr(join(root, "tidak-ada"))).resolves.toBeUndefined();
});

it.skipIf(process.platform === "win32")("pembersih QRIS tidak menyentuh tautan atau folder yang bisa ditulis orang lain", async () => {
  const root = mkdtempSync(join(tmpdir(), "uji-qris-"));
  const target = join(root, "dokumen-pengguna");
  const link = join(root, "transppob-qris-tautan");
  const open = join(root, "transppob-qris-terbuka");
  const twoDaysAgo = new Date(Date.now() - 48 * 60 * 60 * 1000);
  mkdirSync(target);
  writeFileSync(join(target, "penting.txt"), "x");
  utimesSync(target, twoDaysAgo, twoDaysAgo);
  symlinkSync(target, link);
  lutimesSync(link, twoDaysAgo, twoDaysAgo);
  mkdirSync(open);
  chmodSync(open, 0o777);
  utimesSync(open, twoDaysAgo, twoDaysAgo);
  await removeStaleQr(root);
  expect([link, join(target, "penting.txt"), open].map((p) => existsSync(p))).toEqual([true, true, true]);
});

it("QRIS tetap tersimpan walau folder sebelumnya sudah dibersihkan proses lain", async () => {
  const first = await saveQr("top_1", Buffer.from("a"));
  rmSync(join(first, ".."), { recursive: true });
  const second = await saveQr("top_1", Buffer.from("b"));
  expect(second).not.toBe(first);
  expect(readFileSync(second, "utf8")).toBe("b");
  if (process.platform !== "win32") {
    expect(statSync(join(second, "..")).mode & 0o777).toBe(0o700);
    expect(statSync(second).mode & 0o777).toBe(0o600);
  }
});
