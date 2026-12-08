import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type { Logger } from "pino";

import type { Principal } from "./principal.js";

declare global {
  namespace Express {
    interface Request {
      /** Correlation id, also returned in the x-request-id response header. */
      id: string;
      /** Verified token info, read by the MCP SDK transport / tool handlers. */
      auth?: AuthInfo;
      /** Normalized verified identity used by the authorization layer. */
      principal?: Principal;
      /** Request-scoped logger. */
      log: Logger;
    }
  }
}

export {};
