# Production deployment guide

This guide describes a provider-neutral deployment behind an HTTPS reverse proxy. It is
operational guidance, not a production-readiness certification. Validate the proxy topology,
network policy, identity-provider claims, database TLS, and monitoring for the target
environment before exposing the service.

## Recommended topology

```text
MCP clients ── HTTPS :443 ──▶ Nginx/reverse proxy ── private HTTP ──▶ Node :8080
                                                                    │
                                                                    └── MongoDB over TLS
```

Expose only the proxy's HTTPS listener publicly. Bind Node to loopback when the proxy is on
the same host (`HOST=127.0.0.1`), or to a private interface when the proxy is separate. In
the latter case, firewall Node's port so only the proxy subnet can connect. Never expose
`AUTH_MODE=dev`; the application only permits dev mode to bind to localhost, and tunnels
must not forward this development endpoint.

## Nginx guidance

Use a default virtual host that rejects unknown hosts, install certificates using your
organization's certificate process, and allow only the intended MCP hostname. The relevant
proxy settings should preserve streaming and overwrite forwarded headers from the actual
connection:

```nginx
server {
    listen 443 ssl;
    server_name mcp.example.com;

    # Configure ssl_certificate, ssl_certificate_key, and current TLS policy here.
    client_max_body_size 1m;
    large_client_header_buffers 4 4k;

    location ^~ /mcp {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header Connection "";
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 1h;
        proxy_send_timeout 1h;
    }

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host $host;
    }
}
```

If there are multiple proxy hops, have the outermost trusted proxy sanitize and rewrite the
forwarding headers. Configure `TRUST_PROXY` with only the immediate proxy address/CIDR that
connects to Node. Do not set it to `true`, a hop count, or a broad default route. Express
uses forwarded protocol and client-address data only when the immediate peer matches that
CIDR. Host validation uses the actual `Host` header and does not rely on forwarded host
values.

The proxy and Node limits should agree: `client_max_body_size` should be no larger than
`MCP_BODY_LIMIT`, and `large_client_header_buffers` should be compatible with
`HTTP_MAX_HEADER_SIZE_BYTES`. Keep response buffering disabled for `/mcp` so SSE stays live.

## Environment configuration

Set configuration through the deployment secret/configuration manager; do not put live
credentials in `.env.example`, images, logs, or source control. At minimum:

```dotenv
NODE_ENV=production
HOST=127.0.0.1
PORT=8080
PUBLIC_BASE_URL=https://mcp.example.com
AUTH_MODE=jwt
JWT_ISSUER=https://identity.example.com/
JWT_AUDIENCE=https://mcp.example.com
JWT_ALGORITHMS=RS256
JWT_JWKS_URI=https://identity.example.com/.well-known/jwks.json
JWT_TENANT_CLAIM=tenant_id
JWT_ROLES_CLAIM=roles
JWT_SCOPES_CLAIM=scope
AUTH_JIT_PROVISION=false
CORS_ALLOWED_ORIGINS=https://approved-client.example.com
MCP_ALLOWED_HOSTS=mcp.example.com
TRUST_PROXY=127.0.0.1/32
MONGODB_URI=mongodb://db.internal/bai_mcp?tls=true
```

For a separate proxy on a private network, set `HOST` to the private interface and
`TRUST_PROXY` to that proxy's exact IP/CIDR. Do not use `AUTH_MODE=dev` on a network
interface.

Use the exact issuer string configured by the identity provider; its trailing slash, if any,
must match the signed `iss`. Configure claim maps when provider role/scope/permission names
differ from internal policy names. Confirm that the token audience identifies this MCP
resource, the tenant claim is issuer-controlled, and the provider signs with an algorithm
in the allowlist. For multiple proxy instances, use their narrow private CIDR and firewall
Node to that subnet. Restrict MongoDB ingress to application nodes and require TLS with
certificate validation.

`CORS_ALLOWED_ORIGINS` is only for browser clients; native MCP clients can omit `Origin`.
Do not use wildcard origins or enable credentialed CORS. This server uses bearer headers,
not cookies. JWT, OAuth, and metrics tokens must be supplied through a secret manager.

## Firewall and process controls

- Public ingress: allow HTTPS to the reverse proxy only.
- Node: allow the configured port only from the local proxy or its private subnet; do not
  publish the Node listener directly.
- MongoDB: allow only application hosts and require TLS.
- Stdio: launch only as a local child process of a trusted MCP host; restrict environment
  access and process permissions. Stdio has no HTTP rate limiter.
- Run Node as a dedicated unprivileged account. Keep Node and operating-system patches
  current and rotate identity-provider/database credentials through the secret manager.

## Monitoring and lifecycle

- Use `/healthz` for liveness. It reports service/uptime only.
- Use `/readyz` for database and static authentication-configuration readiness. It does not
  fetch JWKS on each probe; token verification will fail closed if the issuer/JWKS service
  is unavailable.
- `/metrics` is disabled by default. If enabled, use a strong `METRICS_TOKEN` and restrict
  access to the monitoring network; do not expose it publicly.
- Alert on authentication failures, repeated 429s, readiness failures, MongoDB connection
  errors, active sessions, and audit-write failures. Logs intentionally omit raw exception
  messages that could contain credentials; correlate using request ids and error types.
- On SIGTERM/SIGINT, the HTTP process stops accepting new requests, allows active requests
  and SSE connections up to the configured 15-second drain window, closes remaining
  connections if needed, then closes MCP sessions and MongoDB. Stdio pauses input and waits
  up to 10 seconds for active tool calls before closing.
- Rate-limit stores and MCP sessions are in-process. Multiple Node replicas do not share
  counters or sessions; use a single replica for this design or implement shared session and
  rate-limit infrastructure before horizontal scaling.

For the complete variable list and defaults, see [`.env.example`](../.env.example),
[SECURITY.md](SECURITY.md), and [ARCHITECTURE.md](ARCHITECTURE.md).
