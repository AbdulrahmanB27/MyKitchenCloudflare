import dns from "dns";
dns.setDefaultResultOrder("ipv4first");

import express from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import { getPlatformProxy } from "wrangler";
import { aiRouter } from "./server/aiRoutes";
import { localResolvers } from "./server/social/resolvers/MediaResolver";
import { LocalYtDlpResolver } from "./server/social/resolvers/LocalYtDlpResolver";

localResolvers.push(new LocalYtDlpResolver());

async function startServer() {
  const app = express();
  const PORT = 3000;

  // Middleware for CORS (Cross-Origin Resource Sharing)
  app.use((req, res, next) => {
    res.header("Access-Control-Allow-Origin", "*");
    res.header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
    res.header("Access-Control-Allow-Headers", "Origin, X-Requested-With, Content-Type, Accept, Authorization, x-ai-provider, x-gemini-api-key, x-openai-api-key, x-claude-api-key");
    if (req.method === "OPTIONS") {
      res.sendStatus(200);
      return;
    }
    next();
  });

  // Reads large payloads (e.g. video / image base64), only for the routes here. The worker reads its own.
  app.use(["/api/ai", "/api/import", "/api/debug"], express.json({ limit: "50mb" }));

  // AI Server-Side Gemini API Routes
  app.use("/api/ai", aiRouter);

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

  // Explicit Social Import & Debug routes
  app.post("/api/import/social", async (req, res) => {
    try {
      const { url, instagramCookie: bodyCookie } = req.body || {};
      if (!url) return res.status(400).json({ error: "Missing 'url' parameter" });
      const { socialImportService } = await import("./server/social/SocialImportService");
      const apiKey =
        (req.headers["x-gemini-api-key"] as string) ||
        process.env.GEMINI_API_KEY ||
        process.env.GOOGLE_API_KEY ||
        process.env.API_KEY;
      const instagramCookie =
        (req.headers["x-instagram-cookie"] as string) || bodyCookie || undefined;
      const result = await socialImportService.importSocialUrl(url, {
        env: proxyEnv,
        apiKey,
        instagramCookie,
      });
      res.json(result);
    } catch (err: any) {
      console.error("API /api/import/social error:", err);
      res.status(500).json({ error: err.message || "Failed to import social recipe" });
    }
  });

  app.post("/api/debug/gemini-youtube", async (req, res) => {
    try {
      const { url } = req.body || {};
      if (!url) return res.status(400).json({ error: "Missing 'url' parameter" });
      const { handleDebugGeminiYoutube } = await import("./server/social/debugEndpoint");
      const apiKey = (req.headers["x-gemini-api-key"] as string) || process.env.GEMINI_API_KEY;
      const result = await handleDebugGeminiYoutube(url, apiKey);
      res.json(result);
    } catch (err: any) {
      console.error("API /api/debug/gemini-youtube error:", err);
      res.status(500).json({ error: err.message || "Failed to execute debug test" });
    }
  });

  let workerModule: any;
  try {
    workerModule = await import("./worker");
  } catch (err) {
    console.error("Failed to import worker module:", err);
  }
  const worker = workerModule ? (workerModule.default || workerModule) : null;

  // Handle API routes via worker.ts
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

      const arrayBuffer = await webRes.arrayBuffer();
      res.send(Buffer.from(arrayBuffer));
    } catch (err: any) {
      console.error("API Error in Express bridge:", err);
      res.status(500).json({ error: err.message || "Internal server error" });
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
