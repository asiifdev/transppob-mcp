#!/usr/bin/env node
import { createServer } from "node:http";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isTrustedHttpRequest, loadConfigFromEnv, McpConfigError } from "./config.js";
import { createTransPPOBMcpServer } from "./server.js";

async function runStdio(config: ReturnType<typeof loadConfigFromEnv>): Promise<void> {
  const server = createTransPPOBMcpServer({ config });
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

async function runHttp(config: ReturnType<typeof loadConfigFromEnv>): Promise<void> {
  const httpServer = createServer(async (req, res) => {
    const url = req.url?.split("?")[0] ?? "/";
    if (url === "/healthz") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "ok", mode: config.allowPurchase ? "purchase" : "read_only" }));
      return;
    }
    if (url !== "/mcp") {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not_found" }));
      return;
    }

    if (!isTrustedHttpRequest(config.httpHost, req.headers)) {
      res.writeHead(403, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "forbidden_origin" }));
      return;
    }

    const server = createTransPPOBMcpServer({ config });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res);
  });

  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(config.httpPort, config.httpHost, () => resolve());
  });
  console.error(
    `transppob-mcp Streamable HTTP aktif di http://${config.httpHost}:${config.httpPort}/mcp (allowPurchase=${config.allowPurchase}, allowComplaint=${config.allowComplaint}, maxOrderIdr=${config.maxOrderIdr})`,
  );
}

async function main(): Promise<void> {
  let config: ReturnType<typeof loadConfigFromEnv>;
  try {
    config = loadConfigFromEnv(process.env, process.argv.slice(2));
  } catch (err) {
    if (err instanceof McpConfigError) {
      console.error(`[transppob-mcp] Konfigurasi tidak valid: ${err.message}`);
      process.exit(1);
    }
    throw err;
  }

  if (config.transport === "http" && !["127.0.0.1", "localhost", "::1"].includes(config.httpHost)) {
    console.error("[transppob-mcp] PERINGATAN: mode HTTP tidak berautentikasi; siapa pun yang menjangkau alamat ini memakai kunci API Anda.");
  }
  if (config.transport === "http") {
    await runHttp(config);
  } else {
    await runStdio(config);
  }
}

void main().catch((err) => {
  console.error("[transppob-mcp] Gagal menjalankan server:", err instanceof Error ? err.message : err);
  process.exit(1);
});
