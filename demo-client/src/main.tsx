import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "./style.css";

type JsonSchema = Record<string, unknown>;
type Tool = { name: string; description?: string; inputSchema: JsonSchema };
type Conn = { id: string; name: string; url: string; status: string; tools: Tool[] };
type Status = { connections: Conn[]; planner: string };
type Candidate = { toolName: string; description: string; score: number };
type InvalidField = { field: string; message: string };
type Plan = {
  planId?: string;
  connectionId: string;
  matched: true;
  tool: { name: string; description: string; access: string; inputSchema: JsonSchema };
  arguments: Record<string, unknown>;
  explanation: string;
  confidence: number;
  missingFields: string[];
  invalidFields: InvalidField[];
  unsupportedFields: string[];
  requiresConfirmation: boolean;
  canExecute: boolean;
  candidates: Candidate[];
};
type Clarification = {
  clarificationRequired: true;
  clarification: string;
  ambiguous?: boolean;
  candidates?: Candidate[];
};
type PlanResponse = Plan | Clarification;

async function api<T>(path: string, body?: unknown, method?: string): Promise<T> {
  const r = await fetch(path, {
    method: method ?? (body ? "POST" : "GET"),
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Error((d as { error?: string }).error ?? "Request failed");
  return d as T;
}

function schemaType(schema: JsonSchema): string | undefined {
  return typeof schema.type === "string" ? schema.type : undefined;
}
function isObjectSchema(schema: JsonSchema) {
  return schemaType(schema) === "object" || Boolean(schema.properties);
}
function isArraySchema(schema: JsonSchema) {
  return schemaType(schema) === "array" || Boolean(schema.items);
}
function enumValues(schema: JsonSchema): unknown[] | undefined {
  return Array.isArray(schema.enum) && schema.enum.length ? schema.enum : undefined;
}
function defaultFor(schema: JsonSchema): unknown {
  if (Object.hasOwn(schema, "default")) return schema.default;
  if (enumValues(schema)) return "";
  const t = schemaType(schema);
  if (t === "boolean") return false;
  if (t === "object" || isObjectSchema(schema)) return {};
  if (t === "array" || isArraySchema(schema)) return [];
  return "";
}
function coercePrimitive(schema: JsonSchema, raw: string): unknown {
  const t = schemaType(schema);
  if (t === "integer") return raw === "" ? "" : Number.parseInt(raw, 10);
  if (t === "number") return raw === "" ? "" : Number(raw);
  return raw;
}
function displayType(schema: JsonSchema): string {
  const e = enumValues(schema);
  if (e) return "enum";
  const t = schemaType(schema);
  if (t) return t;
  if (isObjectSchema(schema)) return "object";
  if (isArraySchema(schema)) return "array";
  return "value";
}

function FieldLabel(props: { name: string; schema: JsonSchema; required: boolean }) {
  const { name, schema, required } = props;
  const desc = typeof schema.description === "string" ? schema.description : "";
  return (
    <div className="fieldmeta">
      <span className="fieldname">
        {name}
        {required ? " *" : " (optional)"}
      </span>
      <span className="fieldtype">{displayType(schema)}</span>
      {desc && <span className="fielddesc">{desc}</span>}
    </div>
  );
}

function PrimitiveField(props: {
  name: string;
  schema: JsonSchema;
  required: boolean;
  value: unknown;
  onChange: (v: unknown) => void;
}) {
  const { name, schema, required, value, onChange } = props;
  const enums = enumValues(schema);
  const t = schemaType(schema);
  if (t === "boolean") {
    return (
      <label className="formfield checkbox">
        <FieldLabel name={name} schema={schema} required={required} />
        <input
          type="checkbox"
          checked={Boolean(value)}
          onChange={(e) => onChange(e.target.checked)}
        />
      </label>
    );
  }
  if (enums) {
    return (
      <label className="formfield">
        <FieldLabel name={name} schema={schema} required={required} />
        <select value={String(value ?? "")} onChange={(e) => onChange(e.target.value)}>
          <option value="">Select...</option>
          {enums.map((v) => (
            <option key={String(v)} value={String(v)}>
              {String(v)}
            </option>
          ))}
        </select>
      </label>
    );
  }
  if (t === "integer" || t === "number") {
    return (
      <label className="formfield">
        <FieldLabel name={name} schema={schema} required={required} />
        <input
          type="number"
          value={value === "" || value === undefined ? "" : String(value)}
          onChange={(e) => onChange(coercePrimitive(schema, e.target.value))}
        />
      </label>
    );
  }
  return (
    <label className="formfield">
      <FieldLabel name={name} schema={schema} required={required} />
      <input type="text" value={String(value ?? "")} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

function JsonField(props: {
  name: string;
  schema: JsonSchema;
  required: boolean;
  value: unknown;
  onChange: (v: unknown) => void;
}) {
  const { name, schema, required, value, onChange } = props;
  const [text, setText] = useState(() => JSON.stringify(value ?? defaultFor(schema), null, 2));
  const [err, setErr] = useState("");
  useEffect(() => {
    setText(JSON.stringify(value ?? defaultFor(schema), null, 2));
    setErr("");
  }, [name]);
  return (
    <label className="formfield wide">
      <FieldLabel name={name} schema={schema} required={required} />
      <textarea
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          try {
            onChange(JSON.parse(e.target.value));
            setErr("");
          } catch {
            setErr("Invalid JSON");
          }
        }}
      />
      {err && <span className="inline-error">{err}</span>}
    </label>
  );
}

function SchemaFields(props: {
  schema: JsonSchema;
  value: Record<string, unknown>;
  onChange: (v: Record<string, unknown>) => void;
}) {
  const properties = (props.schema.properties ?? {}) as Record<string, JsonSchema>;
  const required = Array.isArray(props.schema.required) ? (props.schema.required as string[]) : [];
  const entries = Object.entries(properties);
  if (!entries.length) {
    return (
      <div className="notice">
        This tool has no input properties. An empty argument object will be sent.
      </div>
    );
  }
  return (
    <div className="fields">
      {entries.map(([key, schema]) => {
        const t = schemaType(schema);
        const complex =
          t === "object" || t === "array" || isObjectSchema(schema) || isArraySchema(schema);
        const req = required.includes(key);
        if (complex && !enumValues(schema)) {
          return (
            <JsonField
              key={key}
              name={key}
              schema={schema}
              required={req}
              value={props.value[key]}
              onChange={(v) => {
                props.onChange({ ...props.value, [key]: v });
              }}
            />
          );
        }
        return (
          <PrimitiveField
            key={key}
            name={key}
            schema={schema}
            required={req}
            value={props.value[key]}
            onChange={(v) => {
              props.onChange({ ...props.value, [key]: v });
            }}
          />
        );
      })}
    </div>
  );
}

function buildInitialArgs(schema: JsonSchema): Record<string, unknown> {
  const properties = (schema.properties ?? {}) as Record<string, JsonSchema>;
  const required = Array.isArray(schema.required) ? (schema.required as string[]) : [];
  const out: Record<string, unknown> = {};
  for (const [k, s] of Object.entries(properties)) {
    if (Object.hasOwn(s, "default")) out[k] = s.default;
    else if (required.includes(k)) out[k] = defaultFor(s);
    else out[k] = undefined;
  }
  return out;
}

function cleanArgs(schema: JsonSchema, value: Record<string, unknown>): Record<string, unknown> {
  const properties = (schema.properties ?? {}) as Record<string, JsonSchema>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (v === undefined) continue;
    const s = properties[k];
    if (s) {
      const t = schemaType(s);
      if (!Array.isArray(schema.required) || !(schema.required as string[]).includes(k)) {
        if ((t === "string" || enumValues(s)) && v === "") continue;
        if ((t === "number" || t === "integer") && v === "") continue;
      }
    }
    out[k] = v;
  }
  return out;
}

function missingFieldSchema(plan: Plan): JsonSchema | undefined {
  const fields = [...plan.missingFields, ...plan.invalidFields.map((field) => field.field)].filter(
    (field, index, all) => all.indexOf(field) === index,
  );
  if (!fields.length) return undefined;
  const allProperties = (plan.tool.inputSchema.properties ?? {}) as Record<string, JsonSchema>;
  const properties: Record<string, JsonSchema> = {};
  for (const field of fields) {
    const schema = allProperties[field];
    if (schema) properties[field] = schema;
  }
  return {
    type: "object",
    properties,
    required: plan.missingFields.filter((field) => Object.hasOwn(properties, field)),
  };
}

function App() {
  const [status, setStatus] = useState<Status>({ connections: [], planner: "local" });
  const [selected, setSelected] = useState("");
  const [mode, setMode] = useState<"prompt" | "manual">("prompt");
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [tool, setTool] = useState("");
  const [args, setArgs] = useState<Record<string, unknown>>({});
  const [prompt, setPrompt] = useState("");
  const [plan, setPlan] = useState<Plan | null>(null);
  const [fillValues, setFillValues] = useState<Record<string, unknown>>({});
  const [clarification, setClarification] = useState("");
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [error, setError] = useState("");
  const [result, setResult] = useState<unknown>();
  const [busy, setBusy] = useState(false);

  const refresh = () =>
    api<Status>("/api/status")
      .then((s) => {
        setStatus(s);
        if (!selected && s.connections[0]) setSelected(s.connections[0].id);
      })
      .catch((e) => setError(e.message));
  useEffect(() => {
    void refresh();
  }, []);

  const active = status.connections.find((c) => c.id === selected);
  const selectedTool = active?.tools.find((t) => t.name === tool);
  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await f();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed");
    } finally {
      setBusy(false);
    }
  };

  const applyPlanResponse = (proposal: PlanResponse) => {
    if ("clarificationRequired" in proposal) {
      setPlan(null);
      setFillValues({});
      setClarification(proposal.clarification);
      setCandidates(proposal.candidates ?? []);
      setResult(undefined);
      return;
    }
    setClarification("");
    setCandidates([]);
    setPlan(proposal);
    setFillValues(proposal.arguments);
    setResult(undefined);
  };

  return (
    <main>
      <header>
        <div className="brand">UM</div>
        <div>
          <h1>Generic MCP Client</h1>
          <p>Connect remote servers and use their discovered tools</p>
        </div>
        <span className="pill">Local planner</span>
      </header>

      <section className="card">
        <h2>Server connections</h2>
        <div className="formrow">
          <input
            placeholder="Display name"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <input
            placeholder="MCP Streamable HTTP URL"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
          <button
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await api("/api/connections", { name, url });
                setName("");
                setUrl("");
                await refresh();
              })
            }
          >
            Add server
          </button>
        </div>
        {status.connections.map((c) => (
          <div className="serverrow" key={c.id}>
            <button
              className={selected === c.id ? "primary" : ""}
              onClick={() => {
                setSelected(c.id);
                setPlan(null);
                setFillValues({});
                setClarification("");
                setCandidates([]);
                setResult(undefined);
              }}
            >
              {c.name}
            </button>
            <code>{c.url}</code>
            <b>{c.status}</b>
            <button
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await api(
                    `/api/connections/${c.id}/${c.status === "connected" ? "disconnect" : "connect"}`,
                    {},
                  );
                  await refresh();
                })
              }
            >
              {c.status === "connected" ? "Disconnect" : "Connect"}
            </button>
            <button
              disabled={busy || c.status !== "connected"}
              onClick={() =>
                void run(async () => {
                  await api(`/api/connections/${c.id}/tools/refresh`, {});
                  await refresh();
                })
              }
            >
              Refresh tools
            </button>
            <button
              onClick={() =>
                void run(async () => {
                  await api(`/api/connections/${c.id}`, undefined, "DELETE");
                  if (selected === c.id) setSelected("");
                  await refresh();
                })
              }
            >
              Remove
            </button>
          </div>
        ))}
      </section>

      <div className="layout">
        <section className="card tools">
          <h2>Discovered tools · {active?.tools.length ?? 0}</h2>
          {active?.tools.map((t) => (
            <article key={t.name}>
              <b>{t.name}</b>
              <p>{t.description}</p>
              <details>
                <summary>Input schema</summary>
                <pre>{JSON.stringify(t.inputSchema, null, 2)}</pre>
              </details>
            </article>
          ))}
          {!active && <p className="muted">Add and select a server.</p>}
        </section>

        <section className="card work">
          <div className="modetoggle">
            <button
              className={mode === "prompt" ? "primary" : ""}
              onClick={() => {
                setMode("prompt");
                setPlan(null);
                setFillValues({});
                setClarification("");
                setCandidates([]);
              }}
            >
              Natural Language Prompt
            </button>
            {/* <button
              className={mode === "manual" ? "primary" : ""}
              onClick={() => {
                setMode("manual");
                setPlan(null);
                setFillValues({});
                setClarification("");
                setCandidates([]);
              }}
            >
              Manual Tool Calling
            </button> */}
          </div>

          {mode === "prompt" && (
            <>
              <h2>Describe what you want to do</h2>
              {active?.status === "connected" ? (
                <>
                  <p className="muted">
                    Connected to {active.name} · {active.tools.length} discovered tools · planning
                    runs locally without an external AI API.
                  </p>
                  <textarea
                    placeholder="Create a Coinremitter invoice for 25 USDT. The customer name is Ronak. Please provide the invoice details after creation."
                    value={prompt}
                    onChange={(e) => {
                      setPrompt(e.target.value);
                      setPlan(null);
                      setFillValues({});
                      setClarification("");
                      setCandidates([]);
                      setResult(undefined);
                    }}
                  />
                  <button
                    className="primary"
                    disabled={busy || !prompt.trim()}
                    onClick={() =>
                      void run(async () => {
                        setPlan(null);
                        setFillValues({});
                        setClarification("");
                        setCandidates([]);
                        setResult(undefined);
                        const proposal = await api<PlanResponse>("/api/plan", {
                          connectionId: active.id,
                          prompt,
                        });
                        applyPlanResponse(proposal);
                      })
                    }
                  >
                    Prepare tool call
                  </button>
                </>
              ) : (
                <p className="muted">Connect a server to use natural-language prompts.</p>
              )}
            </>
          )}

          {mode === "manual" && (
            <>
              <h2>Manual Tool Calling</h2>
              {active?.status === "connected" ? (
                <>
                  <select
                    value={tool}
                    onChange={(e) => {
                      const next = e.target.value;
                      setTool(next);
                      const t = active.tools.find((x) => x.name === next);
                      setArgs(t ? buildInitialArgs(t.inputSchema ?? {}) : {});
                      setPlan(null);
                      setFillValues({});
                      setClarification("");
                      setCandidates([]);
                      setResult(undefined);
                    }}
                  >
                    <option value="">Select a discovered tool</option>
                    {active.tools.map((t) => (
                      <option key={t.name} value={t.name}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                  {selectedTool && (
                    <>
                      <div className="toolmeta">
                        <b>{selectedTool.name}</b>
                        <p>{selectedTool.description || "No description provided."}</p>
                      </div>
                      <SchemaFields
                        schema={selectedTool.inputSchema ?? {}}
                        value={args}
                        onChange={setArgs}
                      />
                      <button
                        className="primary"
                        disabled={busy}
                        onClick={() =>
                          void run(async () => {
                            setPlan(null);
                            setFillValues({});
                            setClarification("");
                            setCandidates([]);
                            setResult(undefined);
                            const proposal = await api<PlanResponse>("/api/manual-plan", {
                              connectionId: active.id,
                              toolName: tool,
                              arguments: cleanArgs(selectedTool.inputSchema ?? {}, args),
                            });
                            applyPlanResponse(proposal);
                          })
                        }
                      >
                        Prepare tool call
                      </button>
                    </>
                  )}
                </>
              ) : (
                <p className="muted">Connect a server to discover and call tools manually.</p>
              )}
            </>
          )}

          {clarification && (
            <div className="notice" role="status">
              <p>{clarification}</p>
              {candidates.length > 0 && (
                <ul className="candidates">
                  {candidates.map((candidate) => (
                    <li key={candidate.toolName}>{candidate.description}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {plan && (
            <div className="preview">
              <h3>Plan preview:</h3>
              <p className="label" style={{ marginTop: "20px" }}>
                Review your request:
              </p>
              {plan.tool.name === "coinremitter_create_invoice" ? (
                <>
                  <p style={{ paddingLeft: "20px" }}>
                    - Create a Coinremitter payment invoice with the following details.
                  </p>
                  {/* <p className="muted">
                    Payment currency is determined by your configured Coinremitter wallet.
                  </p> */}
                </>
              ) : (
                <p>{plan.tool.description}</p>
              )}
              <p className="label" style={{ marginBottom: "10px", marginTop: "20px" }}>
                Request details:
              </p>
              <pre>{JSON.stringify(plan.arguments, null, 2)}</pre>

              {plan.missingFields.length > 0 && (
                <div className="notice">
                  <b>Missing required fields:</b> {plan.missingFields.join(", ")}
                </div>
              )}
              {plan.invalidFields.length > 0 && (
                <div className="notice">
                  <b>Invalid values:</b>{" "}
                  {plan.invalidFields
                    .map((field) => `${field.field} (${field.message})`)
                    .join("; ")}
                </div>
              )}

              {!plan.canExecute && missingFieldSchema(plan) && (
                <>
                  <p className="label">Provide the missing or corrected values</p>
                  <SchemaFields
                    schema={missingFieldSchema(plan)!}
                    value={fillValues}
                    onChange={setFillValues}
                  />
                  <button
                    className="primary"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        const values = cleanArgs(plan.tool.inputSchema, {
                          ...plan.arguments,
                          ...fillValues,
                        });
                        const proposal = await api<PlanResponse>("/api/plan", {
                          connectionId: plan.connectionId,
                          prompt,
                          values,
                        });
                        applyPlanResponse(proposal);
                      })
                    }
                  >
                    Prepare with these values
                  </button>
                </>
              )}

              {plan.requiresConfirmation && (
                <div className="notice">
                  This action will create a payment invoice. Please confirm before continuing.
                </div>
              )}

              <div style={{ marginTop: "20px" }}>
                {plan.canExecute && plan.planId && (
                  <button
                    className="primary"
                    style={{ marginRight: "10px" }}
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        setResult(
                          await api("/api/execute", { planId: plan.planId, confirmed: true }),
                        );
                        setPlan(null);
                        setFillValues({});
                      })
                    }
                  >
                    {plan.requiresConfirmation ? "Confirm and execute" : "Execute"}
                  </button>
                )}
                <button
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      if (plan.planId) {
                        await api<{ cancelled: boolean }>(
                          `/api/plans/${encodeURIComponent(plan.planId)}/cancel`,
                          {},
                        );
                      }
                      setPlan(null);
                      setFillValues({});
                    })
                  }
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {error && <div className="error">{error}</div>}
          {result !== undefined && (
            <div className="result">
              <h3>Actual MCP result</h3>
              <pre>{JSON.stringify(result, null, 2)}</pre>
            </div>
          )}
        </section>
      </div>
      <footer>Tool calls and results are exchanged through the official MCP TypeScript SDK.</footer>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
