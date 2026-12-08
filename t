[1mdiff --git a/.env.example b/.env.example[m
[1mindex e4cbf58..3d07664 100644[m
[1m--- a/.env.example[m
[1m+++ b/.env.example[m
[36m@@ -5,7 +5,8 @@[m
 [m
 # Runtime[m
 NODE_ENV=development[m
[31m-HOST=0.0.0.0[m
[32m+[m[32m# Development binds to loopback. Set a public interface only with AUTH_MODE=jwt.[m
[32m+[m[32mHOST=127.0.0.1[m
 PORT=8080[m
 [m
 # Demo client (set DEMO_AUTH_TOKEN in your shell after minting a local dev token).[m
[36m@@ -26,6 +27,8 @@[m [mPUBLIC_BASE_URL=http://localhost:8080[m
 MONGODB_URI=mongodb://127.0.0.1:27017/bai_mcp[m
 # Optional override for the database name (defaults to the URI database).[m
 MONGODB_DB_NAME=bai_mcp[m
[32m+[m[32mMONGODB_MAX_POOL_SIZE=10[m
[32m+[m[32mMONGODB_SERVER_SELECTION_TIMEOUT_MS=10000[m
 [m
 # ---------------------------------------------------------------------------[m
 # Authentication[m
[36m@@ -51,6 +54,12 @@[m [mJWT_TENANT_CLAIM=tenant_id[m
 # Claim carrying roles (default: roles) and permissions/scopes.[m
 JWT_ROLES_CLAIM=roles[m
 JWT_SCOPES_CLAIM=scope[m
[32m+[m[32mJWT_PERMISSIONS_CLAIM=permissions[m
[32m+[m[32m# Optional JSON maps from provider values to internal policy names. If omitted,[m
[32m+[m[32m# values pass through; when configured, unmapped values are ignored.[m
[32m+[m[32mJWT_ROLE_MAPPINGS=[m
[32m+[m[32mJWT_SCOPE_MAPPINGS=[m
[32m+[m[32mJWT_PERMISSION_MAPPINGS=[m
 # Optional: reject tokens older than this many seconds (defense in depth).[m
 JWT_MAX_TOKEN_AGE_SECONDS=[m
 # Clock skew tolerance in seconds.[m
[36m@@ -72,8 +81,10 @@[m [mOAUTH_SCOPES_SUPPORTED=mcp:read,mcp:write,profile:read,stats:read,report:write[m
 # Comma separated list of allowed browser origins. Empty = same-origin only.[m
 # Server-to-server MCP clients (no Origin header) are always allowed.[m
 CORS_ALLOWED_ORIGINS=[m
[31m-# Express "trust proxy" setting (e.g. 1, loopback). Empty = disabled.[m
[32m+[m[32m# Comma-separated exact proxy addresses/CIDRs. Empty means forwarded headers are untrusted.[m
 TRUST_PROXY=[m
[32m+[m[32m# Node HTTP parser maximum request header bytes.[m
[32m+[m[32mHTTP_MAX_HEADER_SIZE_BYTES=16384[m
 # Max JSON request body size for non-MCP routes.[m
 REQUEST_BODY_LIMIT=256kb[m
 # Max JSON body size accepted on the MCP endpoint.[m
[36m@@ -83,17 +94,23 @@[m [mMCP_BODY_LIMIT=1mb[m
 RATE_LIMIT_WINDOW_MS=60000[m
 RATE_LIMIT_MAX=120[m
 MCP_RATE_LIMIT_MAX=60[m
[32m+[m[32mMCP_IP_RATE_LIMIT_MAX=120[m
[32m+[m[32mMCP_AUTH_FAILURE_RATE_LIMIT=20[m
[32m+[m[32mMCP_INITIALIZE_RATE_LIMIT=10[m
[32m+[m[32mMCP_TOOLS_LIST_RATE_LIMIT=120[m
[32m+[m[32mMCP_TOOLS_CALL_RATE_LIMIT=60[m
[32m+[m[32mMCP_EXPENSIVE_TOOL_RATE_LIMIT=20[m
 [m
 # MCP session idle TTL (ms) before a streamable session is reclaimed.[m
 MCP_SESSION_TTL_MS=1800000[m
 [m
[31m-# DNS-rebinding protection Host allowlist for the MCP endpoint (comma separated).[m
[31m-# Recommended in production, e.g. "mcp.example.com".[m
[32m+[m[32m# Additional allowed Host names (comma separated); PUBLIC_BASE_URL host is always allowed.[m
 MCP_ALLOWED_HOSTS=[m
 [m
 # Concurrent MCP session limits (DoS protection).[m
 MCP_MAX_SESSIONS=1000[m
 MCP_MAX_SESSIONS_PER_PRINCIPAL=20[m
[32m+[m[32mMCP_MAX_CONCURRENT_REQUESTS_PER_PRINCIPAL=10[m
 [m
 # ---------------------------------------------------------------------------[m
 # Metrics[m
[1mdiff --git a/package.json b/package.json[m
[1mindex 6fa0093..f20b057 100644[m
[1m--- a/package.json[m
[1m+++ b/package.json[m
[36m@@ -10,8 +10,10 @@[m
   "main": "dist/index.js",[m
   "scripts": {[m
     "dev": "tsx watch src/index.ts",[m
[32m+[m[32m    "dev:stdio": "tsx src/stdio.ts",[m
     "build": "tsc -p tsconfig.build.json",[m
     "start": "node dist/index.js",[m
[32m+[m[32m    "stdio": "node dist/stdio.js",[m
     "typecheck": "tsc --noEmit",[m
     "lint": "eslint .",[m
     "lint:fix": "eslint . --fix",[m
