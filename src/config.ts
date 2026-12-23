export type TransportMode = "stdio" | "http";

export type McpServerConfig = {
  apiKey: string;
  baseUrl?: string;
  timeoutMs?: number;
  allowPurchase: boolean;
  /** Izinkan agen mengajukan dan mengonfirmasi komplain (tidak memindahkan uang, tetapi diteruskan ke tim). */
  allowComplaint: boolean;
  /** Izinkan agen membuat tagihan top-up saldo dan melapor sudah bayar. Uangnya tetap dibayar merchant sendiri. */
  allowTopup: boolean;
  /** Buka gambar QRIS otomatis di mesin ini (stdio). */
  openQr: boolean;
  allowCheck: boolean;
  maxOrderIdr: number;
  transport: TransportMode;
  httpHost: string;
  httpPort: number;
};

export class McpConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "McpConfigError";
  }
}

function parseBoolEnv(raw: string | undefined, name: string): boolean {
  if (!raw) return false;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "true" || normalized === "1") return true;
  if (normalized === "false" || normalized === "0" || normalized === "") return false;
  throw new McpConfigError(
    `Nilai boolean tidak valid pada ${name}: "${raw}" (gunakan "true" atau "false").`,
  );
}

function parseNonNegativeIntEnv(raw: string | undefined, name: string, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new McpConfigError(`${name} harus berupa bilangan bulat non-negatif, bukan "${raw}".`);
  }
  const n = Number(trimmed);
  if (!Number.isSafeInteger(n) || n < 0) {
    throw new McpConfigError(`${name} di luar rentang bilangan bulat aman.`);
  }
  return n;
}

export function loadConfigFromEnv(env: Record<string, string | undefined> = process.env, argv: string[] = []): McpServerConfig {
  const apiKey = env.TRANSPPOB_API_KEY?.trim() ?? "";
  if (!apiKey) {
    throw new McpConfigError(
      "TRANSPPOB_API_KEY wajib diisi (kunci API sandbox atau produksi TransPPOB).",
    );
  }

  const baseUrl = env.TRANSPPOB_BASE_URL?.trim() || undefined;
  const timeoutMsRaw = env.TRANSPPOB_TIMEOUT_MS?.trim();
  const timeoutMs = timeoutMsRaw
    ? parseNonNegativeIntEnv(timeoutMsRaw, "TRANSPPOB_TIMEOUT_MS", 30000)
    : undefined;
  if (timeoutMs !== undefined && timeoutMs <= 0) {
    throw new McpConfigError("TRANSPPOB_TIMEOUT_MS harus lebih dari 0.");
  }

  const allowPurchase = parseBoolEnv(env.TRANSPPOB_MCP_ALLOW_PURCHASE, "TRANSPPOB_MCP_ALLOW_PURCHASE");
  const allowComplaint = parseBoolEnv(env.TRANSPPOB_MCP_ALLOW_COMPLAINT, "TRANSPPOB_MCP_ALLOW_COMPLAINT");
  const allowTopup = parseBoolEnv(env.TRANSPPOB_MCP_ALLOW_TOPUP, "TRANSPPOB_MCP_ALLOW_TOPUP");
  // Baku menyala: matikan dengan "false" pada mesin tanpa layar.
  const openQr = env.TRANSPPOB_MCP_OPEN_QR?.trim() ? parseBoolEnv(env.TRANSPPOB_MCP_OPEN_QR, "TRANSPPOB_MCP_OPEN_QR") : true;
  const allowCheck = parseBoolEnv(env.TRANSPPOB_MCP_ALLOW_CHECK, "TRANSPPOB_MCP_ALLOW_CHECK");
  const maxOrderIdr = parseNonNegativeIntEnv(
    env.TRANSPPOB_MCP_MAX_ORDER_IDR,
    "TRANSPPOB_MCP_MAX_ORDER_IDR",
    0,
  );

  let transport: TransportMode = env.TRANSPPOB_MCP_TRANSPORT?.trim().toLowerCase() === "http" ? "http" : "stdio";
  let httpHost = env.TRANSPPOB_MCP_HOST?.trim() || "127.0.0.1";
  let httpPort = parseNonNegativeIntEnv(env.TRANSPPOB_MCP_PORT, "TRANSPPOB_MCP_PORT", 8787);

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--http") {
      transport = "http";
    } else if (arg === "--stdio") {
      transport = "stdio";
    } else if (arg === "--host" && argv[i + 1]) {
      httpHost = argv[++i]!.trim() || "127.0.0.1";
    } else if (arg === "--port" && argv[i + 1]) {
      httpPort = parseNonNegativeIntEnv(argv[++i], "--port", 8787);
    }
  }

  if (httpPort <= 0 || httpPort > 65535) {
    throw new McpConfigError(`Port HTTP tidak valid: ${httpPort} (harus 1..65535).`);
  }

  return {
    apiKey,
    baseUrl,
    timeoutMs,
    allowPurchase,
    allowComplaint,
    allowTopup,
    openQr,
    allowCheck,
    maxOrderIdr,
    transport,
    httpHost,
    httpPort,
  };
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

/**
 * Mode HTTP tidak berautentikasi dan memegang kunci API merchant. Saat hanya melayani mesin sendiri, tolak Host dan
 * Origin asing supaya halaman web tidak bisa menjangkaunya lewat DNS rebinding.
 */
export function isTrustedHttpRequest(bindHost: string, headers: { host?: string; origin?: string }): boolean {
  if (!LOOPBACK.has(bindHost)) return true; // dibuka ke jaringan dengan sengaja: pembatasan ada di depannya
  const hostname = (value: string): string => {
    try {
      return new URL(value).hostname;
    } catch {
      return "";
    }
  };
  if (!headers.host || !LOOPBACK.has(hostname(`http://${headers.host}`))) return false;
  return headers.origin === undefined || LOOPBACK.has(hostname(headers.origin));
}
