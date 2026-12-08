import { randomUUID } from "node:crypto";

import type { RequestHandler } from "express";

import { getRootLogger, runWithRequestContext } from "../logging/index.js";

const VALID_REQUEST_ID = /^[A-Za-z0-9._-]{8,128}$/;

/**
 * Assigns a correlation id (from x-request-id when well-formed, otherwise a
 * fresh UUID), exposes it as a response header, and runs the rest of the
 * request inside an AsyncLocalStorage context with a bound logger.
 */
export function requestContext(): RequestHandler {
  return (req, res, next) => {
    const incoming = req.header("x-request-id");
    const requestId = incoming && VALID_REQUEST_ID.test(incoming) ? incoming : randomUUID();

    req.id = requestId;
    res.setHeader("x-request-id", requestId);

    const logger = getRootLogger().child({ requestId });
    req.log = logger;

    runWithRequestContext({ requestId, logger }, () => next());
  };
}
