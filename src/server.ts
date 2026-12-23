import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { TransPPOBClient } from "@transppob/sdk";
import { z } from "zod";
import type { McpServerConfig } from "./config.js";

export type TransPPOBMcpOptions = {
  config: Pick<McpServerConfig, "apiKey" | "baseUrl" | "timeoutMs" | "allowPurchase" | "maxOrderIdr"> & { allowComplaint?: boolean; allowTopup?: boolean };
  client?: TransPPOBClient;
};

// Keluaran ringkas (tanpa indentasi): dibaca model, jadi spasi hanya membuang token.
const DEFAULT_LIMIT = 20;

const INSTRUCTIONS = [
  "TransPPOB: katalog, pesanan, transaksi, saldo, top-up saldo, dan komplain produk digital.",
  "create_topup hanya membuat tagihan: merchant membayarnya sendiri, dan di produksi saldo bertambah setelah pembayaran terverifikasi (status credited). QRIS tidak bisa dipindai dari chat, arahkan ke panel merchant menu Top-up. Panggil report_topup_payment hanya bila pengguna menyatakan sudah membayar.",
  "Status pending, processing, atau pending_verification BUKAN gagal: jangan membeli ulang; cek status lagi.",
  "Untuk mengulang permintaan beli, pakai reference yang sama.",
  "Status success belum menjamin produk diterima pelanggan. Bila pelanggan mengeluh, ajukan create_complaint pada hari yang sama memakai transaction_id (ada di hasil order atau list_transactions). Jangan mengajukan komplain tanpa keluhan nyata.",
].join("\n");

const READ_ONLY = { readOnlyHint: true, idempotentHint: true, openWorldHint: false } as const;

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
        text: JSON.stringify(payload),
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
        text: JSON.stringify(details),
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
        text: JSON.stringify({ error: true, code, message }),
      },
    ],
  };
}

// Agen memberi tanggal WIB; API menerima RFC 3339 dan menganggap `to` eksklusif.
const WIB_DATE = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((d) => !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().startsWith(d), "tanggal tidak ada");

function startOfWibDay(date: string, addDays = 0): string {
  const day = new Date(Date.parse(date) + addDays * 86_400_000).toISOString().slice(0, 10);
  return `${day}T00:00:00+07:00`;
}

export function createTransPPOBMcpServer(options: TransPPOBMcpOptions): McpServer {
  const { config } = options;
  const client =
    options.client ??
    new TransPPOBClient(config.apiKey, {
      ...(config.baseUrl ? { baseUrl: config.baseUrl } : {}),
      ...(config.timeoutMs ? { timeoutMs: config.timeoutMs } : {}),
    });

  const server = new McpServer({ name: "transppob", version: "0.3.0" }, { instructions: INSTRUCTIONS });

  const run = async (call: () => Promise<unknown>): Promise<ToolTextResult> => {
    try {
      return formatSuccess(await call());
    } catch (err) {
      return formatError(err, config.apiKey);
    }
  };
  const complaintGate = (): ToolTextResult | null =>
    config.allowComplaint
      ? null
      : rejectGuard("complaint_disabled", "Komplain lewat MCP belum diizinkan. Set TRANSPPOB_MCP_ALLOW_COMPLAINT=true untuk mengaktifkan.");
  const topupGate = (): ToolTextResult | null =>
    config.allowTopup
      ? null
      : rejectGuard("topup_disabled", "Top-up lewat MCP belum diizinkan. Set TRANSPPOB_MCP_ALLOW_TOPUP=true untuk mengaktifkan.");
  // Parameter yang tidak diisi tidak ikut dikirim.
  const defined = <T extends Record<string, unknown>>(o: T): { [K in keyof T]?: Exclude<T[K], undefined> } =>
    Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== "")) as never;
  const paging = {
    cursor: z.string().min(1).optional().describe("Kursor halaman berikutnya."),
    limit: z.number().int().min(1).max(100).optional().describe(`Jumlah item (1-100, baku ${DEFAULT_LIMIT}).`),
  };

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
          limit: args.limit ?? DEFAULT_LIMIT,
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

  server.registerTool(
    "list_categories",
    { title: "Daftar Kategori Produk", description: "Slug kategori untuk dipakai di search_offers.", annotations: READ_ONLY, inputSchema: {} },
    () => run(() => client.catalog.listCategories()),
  );

  server.registerTool(
    "list_transactions",
    {
      title: "Daftar Transaksi",
      description: "Riwayat transaksi (terbaru dulu), termasuk yang dibuat lewat order. Dipakai untuk mencari transaction_id.",
      annotations: READ_ONLY,
      inputSchema: {
        status: z
          .enum(["created", "processing", "success", "failed", "rejected", "pending_verification", "reversed"])
          .optional()
          .describe("Saring menurut status."),
        reference: z.string().min(1).max(128).optional().describe("Referensi pada transaksi yang dibuat dengan reference."),
        from: WIB_DATE.optional().describe("Tanggal awal YYYY-MM-DD (WIB)."),
        to: WIB_DATE.optional().describe("Tanggal akhir YYYY-MM-DD (WIB), termasuk seharian penuh."),
        ...paging,
      },
    },
    ({ from, to, ...args }) =>
      run(() =>
        client.transactions.list(
          defined({ ...args, from: from && startOfWibDay(from), to: to && startOfWibDay(to, 1), limit: args.limit ?? DEFAULT_LIMIT }),
        ),
      ),
  );

  server.registerTool(
    "get_transaction",
    {
      title: "Detail Transaksi",
      description: "Status, SN atau token, dan alasan gagal satu transaksi.",
      annotations: READ_ONLY,
      inputSchema: { transaction_id: z.string().min(1).max(64).describe("ID transaksi (txn_...).") },
    },
    ({ transaction_id }) => run(() => client.transactions.get(transaction_id)),
  );

  server.registerTool(
    "list_balance_movements",
    { title: "Mutasi Saldo", description: "Mutasi saldo terbaru: top-up, pembelian, dan pengembalian dana.", annotations: READ_ONLY, inputSchema: paging },
    (args) => run(() => client.balance.listMovements(defined({ ...args, limit: args.limit ?? DEFAULT_LIMIT }))),
  );

  server.registerTool(
    "create_complaint",
    {
      title: "Ajukan Komplain Transaksi",
      description:
        "Komplain atas transaksi yang bermasalah, satu alasan untuk 1-100 transaksi. not_received, invalid_serial, wrong_product, other: transaksi success. cancel_request: transaksi yang masih diproses terlalu lama. Ajukan hanya berdasarkan keluhan nyata. Memerlukan TRANSPPOB_MCP_ALLOW_COMPLAINT=true.",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        transaction_ids: z.array(z.string().min(1).max(64)).min(1).max(100).describe("ID transaksi (txn_...)."),
        reason: z.enum(["not_received", "invalid_serial", "wrong_product", "cancel_request", "other"]).describe("Alasan komplain."),
        note: z.string().max(500).optional().describe("Catatan; wajib bila reason=other."),
      },
    },
    async (args) => {
      const blocked = complaintGate();
      if (blocked) return blocked;
      return run(() =>
        client.complaints.create({ transaction_ids: args.transaction_ids, reason: args.reason, ...defined({ note: args.note }) }),
      );
    },
  );

  server.registerTool(
    "list_complaints",
    {
      title: "Daftar Komplain",
      description: "Status komplain dan hasilnya.",
      annotations: READ_ONLY,
      inputSchema: {
        status: z.enum(["open", "received", "in_progress", "refunded", "delivered", "closed"]).optional().describe("Saring status."),
        transaction_id: z.string().min(1).max(64).optional().describe("Komplain untuk satu transaksi."),
        ...paging,
      },
    },
    (args) => run(() => client.complaints.list(defined({ ...args, limit: args.limit ?? DEFAULT_LIMIT }))),
  );

  server.registerTool(
    "confirm_complaint_delivered",
    {
      title: "Tandai Produk Sudah Diterima",
      description: "Menutup komplain karena produk ternyata sudah diterima pelanggan. Memerlukan TRANSPPOB_MCP_ALLOW_COMPLAINT=true.",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      inputSchema: { complaint_id: z.string().min(1).max(64).describe("ID komplain (cmp_...).") },
    },
    async ({ complaint_id }) => {
      const blocked = complaintGate();
      if (blocked) return blocked;
      return run(() => client.complaints.confirmDelivered(complaint_id));
    },
  );

  server.registerTool(
    "list_topups",
    {
      title: "Riwayat Top-up",
      description: "Daftar permintaan top-up saldo, terbaru dulu.",
      annotations: READ_ONLY,
      inputSchema: {
        status: z.enum(["pending", "awaiting_verification", "credited", "expired", "rejected", "cancelled"]).optional().describe("Saring menurut status."),
        ...paging,
      },
    },
    (args) => run(() => client.topups.list(defined({ ...args, limit: args.limit ?? DEFAULT_LIMIT }))),
  );

  server.registerTool(
    "get_topup",
    {
      title: "Status Top-up",
      description: "Status, jumlah yang harus dibayar, rekening tujuan, dan batas waktu satu top-up.",
      annotations: READ_ONLY,
      inputSchema: { topup_id: z.string().min(1).max(64).describe("ID top-up (top_...).") },
    },
    ({ topup_id }) => run(() => client.topups.get(topup_id)),
  );

  server.registerTool(
    "create_topup",
    {
      title: "Buat Tagihan Top-up",
      description:
        "Membuat tagihan isi saldo (QRIS atau transfer bank). Tidak memindahkan uang: merchant membayar sendiri sesuai amount_payable sebelum expires_at. Untuk mengulang permintaan yang sama pakai reference yang sama.",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        reference: z
          .string()
          .regex(/^[\x21-\x7e]{4,64}$/)
          .describe("ID permintaan milik Anda (4-64 karakter tanpa spasi). Baru untuk tiap top-up baru."),
        amount: z.number().int().min(10_000).describe("Nominal top-up dalam rupiah, minimal 10000."),
        method: z.enum(["qris_dynamic", "bank_transfer"]).describe("Cara bayar. Transfer bank bisa dibayar langsung dari rincian di chat."),
        bank: z.enum(["bsi", "bca", "seabank"]).optional().describe("Wajib bila method=bank_transfer, kosongkan untuk QRIS."),
      },
    },
    async ({ reference, amount, method, bank }) => {
      const gated = topupGate();
      if (gated) return gated;
      if ((method === "bank_transfer") !== (bank !== undefined)) {
        return rejectGuard("invalid_bank", "bank wajib untuk bank_transfer dan tidak dipakai untuk qris_dynamic.");
      }
      return run(() => client.topups.create({ amount, method, ...(bank ? { bank } : {}) }, reference));
    },
  );

  server.registerTool(
    "report_topup_payment",
    {
      title: "Lapor Sudah Bayar Top-up",
      description: "Memberi tahu bahwa merchant sudah membayar tagihan top-up, supaya diverifikasi. Tidak menambah saldo.",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: { topup_id: z.string().min(1).max(64).describe("ID top-up (top_...).") },
    },
    async ({ topup_id }) => topupGate() ?? run(() => client.topups.reportPayment(topup_id)),
  );

  return server;
}
