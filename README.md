<p align="center">
  <img src="https://transppob.asia/brand/transppob-wordmark.svg" alt="TransPPOB" height="40">
</p>

<p align="center">
  <a href="https://transppob.asia">Website</a> ·
  <a href="https://docs.transppob.asia">Dokumentasi API</a> ·
  <a href="https://github.com/asiifdev/transppob-mcp">GitHub</a> ·
  <a href="https://www.npmjs.com/package/@transppob/mcp">npm</a>
</p>

# @transppob/mcp

**Biarkan AI agent Anda bertransaksi produk digital.** Server [Model Context Protocol](https://modelcontextprotocol.io) resmi TransPPOB: dari Claude, Cursor, atau agen buatan sendiri, cari pulsa, paket data, token PLN, saldo e-wallet, dan top-up game; cek identitas pelanggan; pesan; pantau; isi saldo; dan ajukan komplain.

*Official MCP server for TransPPOB, an Indonesian digital products and bill payment (PPOB) API. Read-only by default.*

- "Carikan paket data 30 hari di bawah Rp 100.000."
- "Cek dulu nama pemilik nomor e-wallet ini."
- "Transaksi mana yang masih tertunda?"

Panduan lengkap: https://transppob.asia/ai-agent/ · Akun sandbox gratis: https://transppob.asia/daftar/

## Lihat dan coba di Glama

<a href="https://glama.ai/mcp/servers/asiifdev/transppob-mcp"><img src="https://glama.ai/mcp/servers/asiifdev/transppob-mcp/badges/score.svg" alt="Skor @transppob/mcp di Glama" /></a>

Di [halaman Glama](https://glama.ai/mcp/servers/asiifdev/transppob-mcp) Anda bisa melihat daftar tool beserta skor kualitasnya, dan mencoba server ini lewat MCP Inspector sebelum memasangnya.

## Instalasi & Menjalankan (stdio)

Cara tercepat via `npx` (butuh Node.js >= 20):

```bash
TRANSPPOB_API_KEY="sk_test_..." npx -y @transppob/mcp
```

Atau dari sumber lokal:

```bash
npm install
npm run build
TRANSPPOB_API_KEY="sk_test_..." node dist/cli.js
```

Secara bawaan server berjalan dalam **mode baca-saja** (`TRANSPPOB_MCP_ALLOW_PURCHASE=false`).

### Claude Code

```bash
claude mcp add transppob --env TRANSPPOB_API_KEY=sk_test_... -- npx -y @transppob/mcp
```

### Contoh Konfigurasi Claude Desktop / Cursor

```json
{
  "mcpServers": {
    "transppob": {
      "command": "npx",
      "args": ["-y", "@transppob/mcp"],
      "env": {
        "TRANSPPOB_API_KEY": "sk_test_...",
        "TRANSPPOB_MCP_ALLOW_PURCHASE": "false",
        "TRANSPPOB_MCP_ALLOW_TOPUP": "false",
        "TRANSPPOB_MCP_ALLOW_CHECK": "false",
        "TRANSPPOB_MCP_MAX_ORDER_IDR": "0"
      }
    }
  }
}
```

## Variabel Lingkungan

| Variabel | Wajib | Default | Keterangan |
|---|---|---|---|
| `TRANSPPOB_API_KEY` | Ya | — | Kunci API sandbox (`sk_test_...`) atau produksi (`sk_live_...`). |
| `TRANSPPOB_BASE_URL` | Tidak | Default SDK (`https://api.transppob.asia/v1`) | Override base URL API bila diperlukan (mis. staging/sandbox khusus). |
| `TRANSPPOB_TIMEOUT_MS` | Tidak | `30000` | Timeout HTTP SDK dalam milidetik. |
| `TRANSPPOB_MCP_ALLOW_PURCHASE` | Tidak | `false` | Set `"true"` untuk mengizinkan `create_order` & `confirm_postpaid_order`. |
| `TRANSPPOB_MCP_ALLOW_COMPLAINT` | Tidak | `false` | Set `"true"` untuk mengizinkan `create_complaint` & `confirm_complaint_delivered`. |
| `TRANSPPOB_MCP_ALLOW_TOPUP` | Tidak | `false` | Set `"true"` untuk mengizinkan `create_topup` & `report_topup_payment`. Kunci API perlu izin `balance:write`. |
| `TRANSPPOB_MCP_OPEN_QR` | Tidak | `true` | Gambar QRIS top-up langsung dibuka di layar (mode stdio). Set `"false"` pada mesin tanpa layar. |
| `TRANSPPOB_MCP_ALLOW_CHECK` | Tidak | `false` | Set `"true"` untuk mengizinkan `check_identity`. Di produksi cek yang berhasil ditagih dari saldo. Kunci API perlu izin `checks:write`. |
| `TRANSPPOB_MCP_MAX_ORDER_IDR` | Ya jika beli aktif | `0` | Batas maksimal nominal transaksi (IDR). Jika `<= 0`, pembelian ditolak (fail-closed). |
| `TRANSPPOB_MCP_TRANSPORT` | Tidak | `stdio` | `"stdio"` atau `"http"` (Streamable HTTP di `/mcp`). |
| `TRANSPPOB_MCP_HOST` | Tidak | `127.0.0.1` | Host bind untuk mode HTTP. |
| `TRANSPPOB_MCP_PORT` | Tidak | `8787` | Port bind untuk mode HTTP. |

## Daftar Tool MCP

1. `search_offers` — Cari produk yang bisa dipesan berdasarkan kata kunci, kategori, dan brand; hasilnya memuat `code` untuk `create_order`.
2. `get_offer` — Harga, ketersediaan, dan input yang dibutuhkan satu produk berdasarkan `code`.
3. `check_balance` — Cek saldo dompet akun merchant pada environment API key aktif.
4. `check_identity` — Validasi ID game / akun e-wallet / pelanggan PLN / tagihan (`/v1/checks`). Ditagih di produksi, butuh `TRANSPPOB_MCP_ALLOW_CHECK=true`.
5. `create_order` — Buat transaksi prabayar atau inquiry pascabayar (terjaga guard pembelian & batas IDR).
6. `confirm_postpaid_order` — Konfirmasi pembayaran tagihan pascabayar `need_action` setelah verifikasi nominal <= batas IDR.
7. `get_order_status` — Pantau status order, nomor seri/SN, atau rincian error.
8. `list_categories` — Daftar kategori produk.
9. `list_transactions` — Riwayat transaksi (mencari `transaction_id`).
10. `get_transaction` — Detail satu transaksi.
11. `list_balance_movements` — Mutasi saldo.
12. `create_complaint` — Ajukan komplain (satu alasan, 1-100 transaksi) untuk transaksi success atau yang masih diproses; `cancel_request` hanya untuk yang masih diproses. Butuh `TRANSPPOB_MCP_ALLOW_COMPLAINT=true`.
13. `list_complaints` — Status komplain.
14. `confirm_complaint_delivered` — Tandai produk sudah diterima. Butuh `TRANSPPOB_MCP_ALLOW_COMPLAINT=true`.
15. `list_topups` — Riwayat top-up saldo.
16. `get_topup` — Status, nominal bayar, dan rekening tujuan satu top-up.
17. `create_topup` — Buat tagihan top-up (QRIS atau transfer bank). Butuh `TRANSPPOB_MCP_ALLOW_TOPUP=true`.
18. `report_topup_payment` — Lapor sudah bayar. Butuh `TRANSPPOB_MCP_ALLOW_TOPUP=true`.
19. `show_topup_qr` — Buka lagi gambar QRIS dari tagihan yang masih `pending`.

### Parameter tiap tool

Tidak ada saringan lain di luar yang tercantum. Status "masih tertunda" di riwayat transaksi adalah `processing` atau `pending_verification`.

| Tool | Parameter |
|---|---|
| `search_offers` | `q`, `category`, `brand`, `available`, `cursor`, `limit` |
| `get_offer` | `code` |
| `check_balance` | tanpa parameter |
| `check_identity` | `product_code`, `customer_no`, `extra_inputs`, `reference`, `idempotency_key` |
| `create_order` | `reference`, `product_code`, `customer_no`, `extra_inputs`, `max_price` |
| `confirm_postpaid_order` | `order_id` |
| `get_order_status` | `order_id` atau `reference` |
| `list_categories` | tanpa parameter |
| `list_transactions` | `status` (`created`, `processing`, `success`, `failed`, `rejected`, `pending_verification`, `reversed`), `reference`, `from` dan `to` (YYYY-MM-DD, WIB; `to` termasuk seharian), `cursor`, `limit` |
| `get_transaction` | `transaction_id` |
| `list_balance_movements` | `cursor`, `limit` (tanpa saringan tanggal) |
| `create_complaint` | `transaction_ids`, `reason` (`not_received`, `invalid_serial`, `wrong_product`, `cancel_request`, `other`), `note` |
| `list_complaints` | `status` (`open`, `received`, `in_progress`, `refunded`, `delivered`, `closed`), `transaction_id`, `cursor`, `limit` |
| `confirm_complaint_delivered` | `complaint_id` |
| `list_topups` | `status` (`pending`, `awaiting_verification`, `credited`, `expired`, `rejected`, `cancelled`), `cursor`, `limit` |
| `get_topup` | `topup_id` |
| `create_topup` | `reference`, `amount`, `method` (`qris_dynamic`, `bank_transfer`), `bank` (`bsi`, `bca`, `seabank`) |
| `report_topup_payment` | `topup_id` |
| `show_topup_qr` | `topup_id` |

Ajukan komplain pada hari transaksi yang sama (sampai 23.59 WIB). Kunci API perlu izin `transactions:write` untuk mengajukan.

## Top-up saldo

Agen hanya membuat tagihan. Uangnya Anda bayar sendiri, dan di produksi saldo bertambah setelah pembayaran terverifikasi (sandbox langsung masuk). Transfer bank bisa dibayar dari rincian di chat. Untuk QRIS, server membuat gambarnya di komputer Anda, menyimpannya sebagai berkas PNG sementara, lalu membukanya dengan penampil gambar bawaan sehingga bisa langsung dipindai; host yang bisa menampilkan gambar juga menerimanya di chat. Bila jendelanya tidak muncul, buka berkas `qr_file` yang disebut, atau pakai panel merchant menu Top-up. QRIS hanya terbit dengan kunci produksi.

## Mode HTTP

Mode HTTP **tidak berautentikasi**: siapa pun yang menjangkau alamatnya memakai kunci API Anda. Biarkan di `127.0.0.1` (permintaan dengan `Host`/`Origin` asing ditolak), atau taruh di belakang proxy berautentikasi.
