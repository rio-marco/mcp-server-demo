import type { ErrorRequestHandler, RequestHandler } from "express";

import { getLogger } from "../logging/index.js";
import { AppError, isAppError } from "../utils/errors.js";

interface BodyParserError extends Error {
  type?: string;
  status?: number;
  statusCode?: number;
}

function normalizeError(error: unknown): AppError {
  if (isAppError(error)) return error;

  const candidate = error as BodyParserError | undefined;
  if (candidate?.type === "entity.too.large") {
    return new AppError("PAYLOAD_TOO_LARGE");
  }
  if (
    candidate?.type === "entity.parse.failed" ||
    (error instanceof SyntaxError && "body" in error)
  ) {
    return new AppError("VALIDATION_ERROR", { message: "Malformed JSON request body." });
  }
  return new AppError("INTERNAL_ERROR", { cause: error });
}

export const notFoundHandler: RequestHandler = (req, _res, next) => {
  next(new AppError("NOT_FOUND", { message: `No route for ${req.method} ${req.path}.` }));
};

export const errorHandler: ErrorRequestHandler = (error, req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }

  const appError = normalizeError(error);
  const logger = req.log ?? getLogger();
  const isServerError = appError.status >= 500;

  if (isServerError) {
    logger.error(
      {
        event: "request_failed",
        code: appError.code,
        status: appError.status,
        errorType: error instanceof Error ? error.name : typeof error,
      },
      "Request failed",
    );
  } else {
    logger.warn(
      { event: "request_rejected", code: appError.code, status: appError.status },
      "Request rejected",
    );
  }

  if (appError.headers) {
    for (const [name, value] of Object.entries(appError.headers)) {
      res.setHeader(name, value);
    }
  }

  const body: { error: Record<string, unknown> } = {
    error: {
      code: appError.code,
      message: appError.publicMessage,
      requestId: req.id,
    },
  };

  if (appError.code === "VALIDATION_ERROR" && appError.details) {
    body.error.details = appError.details;
  }

  res.status(appError.status).json(body);
};
