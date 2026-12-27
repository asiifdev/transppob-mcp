import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { lstat, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import QRCode from "qrcode";

/** Membuka berkas dengan penampil bawaan sistem. false = tidak berhasil dibuka. */
export type OpenFile = (path: string) => Promise<boolean>;

export const openWithSystemViewer: OpenFile = (path) => {
  const [command, args] =
    process.platform === "darwin"
      ? ["open", [path]]
      : process.platform === "win32"
        ? ["rundll32", ["url.dll,FileProtocolHandler", path]]
        : ["xdg-open", [path]];
  // Tanpa shell: jalur berkas tidak pernah ditafsirkan sebagai perintah.
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: "ignore", detached: true });
    const settle = (ok: boolean) => {
      clearTimeout(timer);
      child.unref();
      resolve(ok);
    };
    // Sebagian penampil baru selesai saat jendelanya ditutup: masih berjalan sesudah 3 detik = sudah terbuka.
    const timer = setTimeout(() => settle(true), 3000);
    child.once("error", () => settle(false));
    child.once("exit", (code) => settle(code === 0));
  });
};

type TopupLike = { id?: unknown; status?: unknown; method?: unknown; qr_payload?: unknown; expires_at?: unknown };

/** Payload QRIS yang masih layak dibayar, atau alasan mengapa tidak ada yang ditampilkan. */
export function payableQris(topup: TopupLike, now: number): { payload: string } | { reason: string } {
  if (topup.method !== "qris_dynamic") return { reason: "Tagihan ini bukan QRIS; bayar ke rekening pada pay_to." };
  if (topup.status !== "pending") return { reason: `QRIS hanya untuk tagihan yang masih pending (status sekarang: ${String(topup.status)}).` };
  if (typeof topup.expires_at === "string" && Date.parse(topup.expires_at) <= now) {
    return { reason: "Tagihan sudah lewat batas bayar; buat tagihan baru." };
  }
  if (typeof topup.qr_payload !== "string" || topup.qr_payload === "") {
    return { reason: "Tagihan ini tidak membawa QRIS (kunci sandbox tidak menerbitkan QRIS)." };
  }
  return { payload: topup.qr_payload };
}

export function qrPng(payload: string): Promise<Buffer> {
  // margin 4 modul = zona tenang baku supaya kamera mengenali kode.
  return QRCode.toBuffer(payload, { errorCorrectionLevel: "M", margin: 4, scale: 8 });
}

const PREFIX = "transppob-qris-";
const STALE_MS = 24 * 60 * 60 * 1000;

/** Folder yang dibuat proses ini; dihapus saat proses selesai. */
const created = new Set<string>();

function removeCreated(): void {
  for (const path of created) {
    try {
      rmSync(path, { recursive: true, force: true });
    } catch {
      // Sisa folder dibersihkan saat QRIS berikutnya dibuat.
    }
  }
}

/** Hanya folder asli milik pengguna ini yang tidak bisa ditulis orang lain: bukan tautan, bukan milik akun lain. */
async function isStaleOwnDir(path: string, now: number): Promise<boolean> {
  const info = await lstat(path).catch(() => undefined);
  if (!info?.isDirectory() || now - info.mtimeMs <= STALE_MS) return false;
  const uid = process.getuid?.();
  // Windows tidak punya uid; folder sementaranya sudah per pengguna.
  return uid === undefined || (info.uid === uid && (info.mode & 0o022) === 0);
}

/** Menghapus gambar QRIS lama dari proses yang tidak sempat bersih-bersih (mis. dimatikan paksa). */
export async function removeStaleQr(root = tmpdir(), now = Date.now()): Promise<void> {
  const names = await readdir(root).catch(() => [] as string[]);
  await Promise.all(
    names
      .filter((n) => n.startsWith(PREFIX))
      .map(async (n) => {
        const path = join(root, n);
        if (await isStaleOwnDir(path, now)) await rm(path, { recursive: true, force: true }).catch(() => undefined);
      }),
  );
}

export async function saveQr(topupId: string, png: Buffer): Promise<string> {
  await removeStaleQr();
  // Folder pribadi (0700) baru untuk setiap gambar. Folder tidak disimpan untuk dipakai lagi, karena proses lain boleh
  // membersihkannya sesudah sehari dan jalurnya lalu bisa dibuat ulang oleh orang lain.
  const dir = await mkdtemp(join(tmpdir(), PREFIX));
  if (created.size === 0) process.once("exit", removeCreated);
  created.add(dir);
  const name = topupId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64) || "topup";
  const file = join(dir, `${name}.png`);
  await writeFile(file, png, { mode: 0o600, flag: "wx" });
  return file;
}
