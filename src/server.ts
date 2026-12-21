import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { TransPPOBClient } from "@transppob/sdk";
import { z } from "zod";
import type { McpServerConfig } from "./config.js";

export type TransPPOBMcpOptions = {
  config: Pick<McpServerConfig, "apiKey" | "baseUrl" | "timeoutMs" | "allowPurchase" | "maxOrderIdr">;
  client?: TransPPOBClient;
};

type ToolTextResult = {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
};

function sanitizeSecret(text: string, apiKey: string): string {
  if (!apiKey) return text;
  return text.split(apiKey).join("[REDACTED]");
}

function formatSuccess(payload: unknown): ToolTextResult {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(payload, null, 2),
      },
    ],
  };
}

function formatError(err: unknown, apiKey: string): ToolTextResult {
  const details: Record<string, unknown> = {
    error: true,
    message: sanitizeSecret(err instanceof Error ? err.message : String(err), apiKey),
  };

  if (err && typeof err === "object") {
    const obj = err as Record<string, unknown>;
    if (typeof obj.status === "number") details.status = obj.status;
    if (typeof obj.code === "string") details.code = obj.code;
    if (typeof obj.reason === "string") details.reason = obj.reason;
    if (typeof obj.requestId === "string") details.request_id = obj.requestId;
  }

  return {
    isError: true,
    content: [
      {
        type: "text",
        text: JSON.stringify(details, null, 2),
      },
    ],
  };
}

function rejectGuard(code: string, message: string): ToolTextResult {
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: JSON.stringify({ error: true, code, message }, null, 2),
      },
    ],
  };
}

export function createTransPPOBMcpServer(options: TransPPOBMcpOptions): McpServer {
  const { config } = options;
  const client =
    options.client ??
    new TransPPOBClient(config.apiKey, {
      ...(config.baseUrl ? { baseUrl: config.baseUrl } : {}),
      ...(config.timeoutMs ? { timeoutMs: config.timeoutMs } : {}),
    });

  const server = new McpServer({
    name: "transppob",
    version: "0.1.0",
  });

  server.registerTool(
    "search_offers",
    {
      title: "Cari Katalog Offers TransPPOB",
      description:
        "Cari produk digital di katalog publik/merchant TransPPOB berdasarkan kata kunci, kategori (pulsa, data, game, app, voucher, pln_token, pln_bill, ewallet, dll.), brand, rentang harga, dan paginasi kursor.",
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        q: z.string().min(1).max(120).optional().describe("Kata kunci pencarian produk."),
        category: z.string().min(1).max(64).optional().describe("Slug kategori produk."),
        brand: z.string().min(1).max(64).optional().describe("Slug brand/operator produk."),
        type: z.string().min(1).max(64).optional().describe("Tipe offer (offer_type)."),
        min_price: z.number().int().nonnegative().optional().describe("Harga minimum (IDR)."),
        max_price: z.number().int().positive().optional().describe("Harga maksimum (IDR)."),
        cursor: z.string().min(1).optional().describe("Kursor halaman berikutnya."),
        limit: z.number().int().min(1).max(100).optional().describe("Jumlah item per halaman (1-100)."),
      },
    },
    async (args) => {
      try {
        const res = await client.offers.list({
          ...(args.q ? { q: args.q } : {}),
          ...(args.category ? { category: args.category } : {}),
          ...(args.brand ? { brand: args.brand } : {}),
          ...(args.type ? { type: args.type as never } : {}),
          ...(args.min_price !== undefined ? { min_price: args.min_price } : {}),
          ...(args.max_price !== undefined ? { max_price: args.max_price } : {}),
          ...(args.cursor ? { cursor: args.cursor } : {}),
          ...(args.limit !== undefined ? { limit: args.limit } : {}),
        });
        return formatSuccess(res);
      } catch (err) {
        return formatError(err, config.apiKey);
      }
    },
  );

  server.registerTool(
    "get_offer",
    {
      title: "Detail Offer Produk",
      description: "Ambil spesifikasi lengkap, harga IDR, dan status ketersediaan satu produk berdasarkan kode offer.",
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        code: z.string().min(1).max(120).describe("Kode produk (product_code) yang ingin diperiksa."),
      },
    },
    async ({ code }) => {
      try {
        const offer = await client.offers.get(code);
        return formatSuccess(offer);
      } catch (err) {
        return formatError(err, config.apiKey);
      }
    },
  );

  server.registerTool(
    "check_balance",
    {
      title: "Cek Saldo Merchant",
      description: "Memeriksa saldo tersedia dan status dompet akun merchant pada environment API key aktif.",
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {},
    },
    async () => {
      try {
        const balance = await client.balance.get();
        return formatSuccess(balance);
      } catch (err) {
        return formatError(err, config.apiKey);
      }
    },
  );

  server.registerTool(
    "check_identity",
    {
      title: "Validasi Identitas Pelanggan (/v1/checks)",
      description:
        "Memverifikasi nomor pelanggan, ID akun game, e-wallet, atau meter PLN sebelum membuat transaksi pembelian.",
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        product_code: z.string().min(1).max(120).describe("Kode produk pengecekan atau target validasi."),
        customer_no: z.string().min(1).max(120).describe("Nomor tujuan / ID pelanggan."),
        extra_inputs: z
          .record(z.string(), z.unknown())
          .optional()
          .describe("Input tambahan opsional seperti server_id atau zone_id."),
        reference: z.string().min(1).max(128).optional().describe("Referensi idempotensi opsional."),
        idempotency_key: z.string().min(1).max(128).optional().describe("Header Idempotency-Key opsional."),
      },
    },
    async (args) => {
      try {
        const result = await client.checks.create(
          {
            product_code: args.product_code,
            customer_inputs: {
              ...(args.extra_inputs ?? {}),
              customer_no: args.customer_no,
            },
            ...(args.reference ? { reference: args.reference } : {}),
          },
          args.idempotency_key,
        );
        return formatSuccess(result);
      } catch (err) {
        return formatError(err, config.apiKey);
      }
    },
  );

  server.registerTool(
    "create_order",
    {
      title: "Buat Pesanan Produk Digital",
      description:
        "Membuat pesanan prabayar atau memulai inquiry pascabayar. Memerlukan TRANSPPOB_MCP_ALLOW_PURCHASE=true dan menghormati batas anggaran TRANSPPOB_MCP_MAX_ORDER_IDR.",
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        reference: z.string().min(1).max(128).describe("Referensi unik idempoten dari sistem pemanggil."),
        product_code: z.string().min(1).max(120).describe("Kode produk yang akan dibeli."),
        customer_no: z.string().min(1).max(120).describe("Nomor tujuan atau ID akun pelanggan."),
        extra_inputs: z
          .record(z.string(), z.unknown())
          .optional()
          .describe("Input tambahan opsional seperti zone_id atau server_id."),
        max_price: z.number().int().positive().optional().describe("Batas harga maksimum per transaksi (IDR)."),
      },
    },
    async (args) => {
      if (!config.allowPurchase) {
        return rejectGuard(
          "purchase_disabled",
          "Pembelian dinonaktifkan (mode baca-saja). Set TRANSPPOB_MCP_ALLOW_PURCHASE=true untuk mengaktifkan.",
        );
      }
      if (!Number.isSafeInteger(config.maxOrderIdr) || config.maxOrderIdr <= 0) {
        return rejectGuard(
          "budget_not_configured",
          "TRANSPPOB_MCP_MAX_ORDER_IDR wajib disetel > 0 saat pembelian diaktifkan (fail-closed).",
        );
      }
      if (args.max_price !== undefined && args.max_price > config.maxOrderIdr) {
        return rejectGuard(
          "budget_exceeded",
          `max_price (${args.max_price} IDR) melebihi batas anggaran TRANSPPOB_MCP_MAX_ORDER_IDR (${config.maxOrderIdr} IDR).`,
        );
      }

      try {
        const offerRes = await client.offers.get(args.product_code);
        const offer = offerRes.data;
        if (!offer.available) {
          return rejectGuard(
            "offer_unavailable",
            `Produk ${args.product_code} sedang tidak tersedia${offer.reason ? `: ${offer.reason}` : ""}.`,
          );
        }
        if (offer.payment_type === "prepaid" && offer.price.amount > config.maxOrderIdr) {
          return rejectGuard(
            "budget_exceeded",
            `Harga produk ${args.product_code} (${offer.price.amount} IDR) melebihi batas anggaran (${config.maxOrderIdr} IDR).`,
          );
        }

        const effectiveMaxPrice =
          args.max_price !== undefined ? Math.min(args.max_price, config.maxOrderIdr) : config.maxOrderIdr;

        const order = await client.orders.create({
          reference: args.reference,
          product_code: args.product_code,
          customer_inputs: {
            ...(args.extra_inputs ?? {}),
            customer_no: args.customer_no,
          },
          max_price: effectiveMaxPrice,
        });
        return formatSuccess(order);
      } catch (err) {
        return formatError(err, config.apiKey);
      }
    },
  );

  server.registerTool(
    "confirm_postpaid_order",
    {
      title: "Konfirmasi Pembayaran Tagihan Pascabayar",
      description:
        "Mengonfirmasi pembayaran order pascabayar yang berstatus need_action setelah memverifikasi nominal tagihan tidak melampaui batas anggaran.",
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        order_id: z.string().min(1).max(128).describe("ID order TransPPOB yang berstatus need_action."),
      },
    },
    async ({ order_id }) => {
      if (!config.allowPurchase) {
        return rejectGuard(
          "purchase_disabled",
          "Pembelian dinonaktifkan (mode baca-saja). Set TRANSPPOB_MCP_ALLOW_PURCHASE=true untuk mengaktifkan.",
        );
      }
      if (!Number.isSafeInteger(config.maxOrderIdr) || config.maxOrderIdr <= 0) {
        return rejectGuard(
          "budget_not_configured",
          "TRANSPPOB_MCP_MAX_ORDER_IDR wajib disetel > 0 saat pembelian diaktifkan (fail-closed).",
        );
      }

      try {
        const currentRes = await client.orders.get(order_id);
        const current = currentRes.data;
        if (current.status !== "need_action") {
          return rejectGuard(
            "invalid_order_state",
            `Order ${order_id} berstatus "${current.status}", bukan "need_action".`,
          );
        }
        const totalAmount = current.action?.amount.amount ?? current.price?.amount ?? 0;
        if (totalAmount <= 0) {
          return rejectGuard(
            "missing_bill_amount",
            `Nominal tagihan order ${order_id} tidak ditemukan atau <= 0; konfirmasi dibatalkan demi keamanan.`,
          );
        }
        if (totalAmount > config.maxOrderIdr) {
          return rejectGuard(
            "budget_exceeded",
            `Total tagihan order ${order_id} (${totalAmount} IDR) melebihi batas anggaran (${config.maxOrderIdr} IDR).`,
          );
        }

        const confirmed = await client.orders.confirm(order_id);
        return formatSuccess(confirmed);
      } catch (err) {
        return formatError(err, config.apiKey);
      }
    },
  );

  server.registerTool(
    "get_order_status",
    {
      title: "Cek Status Order",
      description: "Memeriksa status terkini, bukti hasil/SN, atau rincian kegagalan untuk satu order.",
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        order_id: z.string().min(1).max(128).describe("ID order TransPPOB."),
      },
    },
    async ({ order_id }) => {
      try {
        const order = await client.orders.get(order_id);
        return formatSuccess(order);
      } catch (err) {
        return formatError(err, config.apiKey);
      }
    },
  );

  return server;
}
