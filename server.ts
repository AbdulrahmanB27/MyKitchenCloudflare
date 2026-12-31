import dns from "dns";
dns.setDefaultResultOrder("ipv4first");

import express from "express";
import path from "path";
import { Readable } from "stream";
import { createServer as createViteServer } from "vite";
import { getPlatformProxy } from "wrangler";
import { localResolvers } from "./server/social/resolvers/MediaResolver";
import { LocalYtDlpResolver } from "./server/social/resolvers/LocalYtDlpResolver";

localResolvers.push(new LocalYtDlpResolver());

async function startServer() {
  const app = express();
  const PORT = 3000;

  // Initialize Wrangler Cloudflare bindings (D1 Database, R2, etc.)
  // This is a local copy in .wrangler/, never the live database.
  let proxyEnv: any = null;
  let proxyCtx: any = { waitUntil() {}, passThroughOnException() {} };
  try {
    const proxy = await getPlatformProxy();
    proxyEnv = proxy.env;
    proxyCtx = proxy.ctx;
  } catch (err) {
    console.warn("Failed to initialize Wrangler platform proxy:", err);
  }

  let workerModule: any;
  try {
    workerModule = await import("./worker");
  } catch (err) {
    console.error("Failed to import worker module:", err);
  }
  const worker = workerModule ? (workerModule.default || workerModule) : null;

  // Every address under /api is answered by worker.ts, the same code that runs on the live site.
  // Add or change them there, not here, or the live site won't have them.
  app.use("/api", async (req, res) => {
    if (!worker) {
      res.status(500).json({ error: "Worker backend non-functional" });
      return;
    }

    try {
      const protocol = req.protocol || "http";
      const host = req.get("host") || `localhost:${PORT}`;
      const fullUrl = `${protocol}://${host}${req.originalUrl}`;

      let bodyBuffer: Buffer | undefined = undefined;
      if (req.method !== "GET" && req.method !== "HEAD") {
        const chunks: Buffer[] = [];
        for await (const chunk of req) {
          chunks.push(chunk);
        }
        if (chunks.length > 0) {
          bodyBuffer = Buffer.concat(chunks);
        }
      }

      const headers = new Headers();
      for (const [key, val] of Object.entries(req.headers)) {
        if (val) {
          if (Array.isArray(val)) {
            val.forEach((v) => headers.append(key, v));
          } else {
            headers.set(key, val);
          }
        }
      }

      const webReq = new Request(fullUrl, {
        method: req.method,
        headers,
        body: bodyBuffer && bodyBuffer.length > 0 ? (bodyBuffer as any) : undefined,
        // @ts-ignore
        duplex: 'half'
      });

      const webRes = await worker.fetch(webReq, proxyEnv || {}, proxyCtx);

      res.status(webRes.status);
      webRes.headers.forEach((value, key) => {
        if (key.toLowerCase() !== "transfer-encoding") {
          res.setHeader(key, value);
        }
      });

      // Passed on bit by bit, so that a long video import isn't cut off for staying silent
      if (webRes.body) Readable.fromWeb(webRes.body as any).on("error", () => res.end()).pipe(res);
      else res.end();
    } catch (err: any) {
      console.error("API Error in Express bridge:", err);
      if (res.headersSent) res.end();
      else res.status(500).json({ error: err.message || "Internal server error" });
    }
  });

  // Vite middleware for development vs static serve for production
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.use((req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
