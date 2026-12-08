import type { RequestHandler } from "express";
import { pinoHttp } from "pino-http";

import { getRootLogger } from "../logging/index.js";
import type { Principal } from "../types/principal.js";
import { principalLogFields } from "../utils/serialize.js";

function isHealthPath(url: string | undefined): boolean {
  const path = (url ?? "").split("?")[0] ?? "";
  return path === "/healthz" || path === "/readyz";
}

/**
 * Structured access logging. Bodies and headers are not logged; the root
 * logger redacts authorization/cookie/token fields as defense in depth.
 */
export function httpLogger(): RequestHandler {
  return pinoHttp({
    logger: getRootLogger(),
    genReqId: (req) => (req as unknown as { id: string }).id,
    autoLogging: { ignore: (req) => isHealthPath(req.url) },
    customLogLevel: (_req, res, err) => {
      if (err) return "error";
      if (res.statusCode >= 500) return "error";
      if (res.statusCode >= 400) return "warn";
      return "info";
    },
    customProps: (req) =>
      principalLogFields((req as unknown as { principal?: Principal }).principal),
    serializers: {
      req: (req) => ({ method: req.method, url: (req.url ?? "").split("?")[0] }),
      res: (res) => ({ statusCode: res.statusCode }),
    },
  }) as unknown as RequestHandler;
}
