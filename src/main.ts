import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { ConfigService } from "@nestjs/config";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { createProxyServer } from "http-proxy";
import type { Server } from "node:http";
import { AppModule } from "./app.module";
import { DetailExceptionFilter } from "./common/filters/detail-exception.filter";

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  const config = app.get(ConfigService);

  const prefix = (config.get<string>("V1_PREFIX") ?? "/api/v1").replace(
    /^\/+|\/+$/g,
    "",
  );
  app.setGlobalPrefix(prefix);
  app.useGlobalFilters(new DetailExceptionFilter());

  const corsOrigins = (config.get<string>("CORS_ORIGINS") ?? "http://localhost:3000")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  app.enableCors({
    origin: corsOrigins,
    credentials: true,
    methods: "GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS",
    allowedHeaders: "*",
  });
  app.enableShutdownHooks();

  // Proxy al servicio quant/ML (Python): Fase 1 REST + WebSocket del screener.
  const quantUrl = (
    config.get<string>("QUANT_SERVICE_URL") ?? "http://127.0.0.1:8001"
  ).replace(/\/$/, "");
  const httpProxyServer = createProxyServer({
    target: quantUrl,
    changeOrigin: false,
    xfwd: true,
  });
  const wsProxyServer = createProxyServer({
    target: quantUrl.replace(/^http/, "ws"),
    ws: true,
    changeOrigin: false,
    xfwd: true,
  });

  httpProxyServer.on("error", (_err: Error, _req: unknown, res: unknown) => {
    const r = res as unknown as {
      headersSent?: boolean;
      writeHead?: (code: number, headers: Record<string, string>) => void;
      end?: (body: string) => void;
      destroy?: () => void;
    };
    if (typeof r.writeHead === "function" && !r.headersSent) {
      r.writeHead(502, { "Content-Type": "application/json" });
      r.end?.(JSON.stringify({ detail: "Servicio quant no disponible" }));
    } else {
      r.destroy?.();
    }
  });
  wsProxyServer.on("error", (_err: Error, _req: unknown, socket: unknown) => {
    (socket as unknown as { destroy?: () => void }).destroy?.();
  });

  const instance = app.getHttpAdapter().getInstance() as {
    use: (
      fn: (
        req: { url?: string },
        res: unknown,
        next: () => void,
      ) => void,
    ) => void;
  };
  const quantBase = `/${prefix}/quant`;
  const wsBase = `/${prefix}/ws`;
  instance.use((req, res, next) => {
    const url = String(req.url ?? "");
    if (
      url === quantBase ||
      url.startsWith(`${quantBase}/`) ||
      url.startsWith(`${quantBase}?`) ||
      url === wsBase ||
      url.startsWith(`${wsBase}/`) ||
      url.startsWith(`${wsBase}?`)
    ) {
      httpProxyServer.web(req as never, res as never);
      return;
    }
    next();
  });

  const server = app.getHttpServer() as Server;
  server.on("upgrade", (req, socket, head) => {
    const url = String(req.url ?? "");
    if (
      url === wsBase ||
      url.startsWith(`${wsBase}/`) ||
      url.startsWith(`${wsBase}?`)
    ) {
      wsProxyServer.ws(req, socket, head);
    } else {
      socket.destroy();
    }
  });

  const port =
    Number(config.get<string>("API_PORT") ?? config.get<string>("PORT") ?? "8000") ||
    8000;
  const host = config.get<string>("API_HOST") ?? "127.0.0.1";
  await app.listen(port, host);
  console.log(
    `[meridian-api] NestJS escuchando en http://${host}:${port} (quant proxy -> ${quantUrl}, ws ${wsBase})`,
  );
}

bootstrap().catch((err) => {
  console.error(err);
  process.exit(1);
});
