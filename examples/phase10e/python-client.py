#!/usr/bin/env python3
"""Minimal external client using the official MCP Python SDK v2 API."""

import argparse
import asyncio
import json
import os
from pathlib import Path
import sys

import httpx2
from mcp.client import Client
from mcp.client.stdio import StdioServerParameters, stdio_client
from mcp.client.streamable_http import streamable_http_client


ROOT = Path(__file__).resolve().parents[2]
RUNTIME_FILE = Path(os.environ.get("PHASE10E_RUNTIME_FILE", "/tmp/bai-mcp-phase10e-runtime.json"))
CLIENT_TOKEN = ""


async def run_client(transport, create_invoice: bool, list_invoices: bool, invoice_id: str | None) -> None:
    async with Client(transport, mode="auto") as client:
        listing = await client.list_tools(cache_mode="bypass")

        async def call_tool(name: str, arguments: dict) -> dict:
            response = await client.call_tool(name, arguments)
            if response.is_error:
                raise RuntimeError(f"{name} returned an MCP tool error")
            return response.structured_content

        result = {
            "protocolVersion": client.protocol_version,
            "tools": [tool.name for tool in listing.tools],
            "profile": await call_tool("get_user_profile", {}),
        }
        if list_invoices or create_invoice:
            result["invoices"] = await call_tool("list_invoices", {"limit": 10})
        if create_invoice:
            result["created"] = await call_tool(
                "create_invoice",
                {
                    "customerName": "Phase 10E Interop Customer",
                    "customerEmail": "phase10e@example.invalid",
                    "description": "Controlled Python MCP client interoperability draft",
                    "lineItems": [{"description": "Interop service", "quantity": 2, "unitPrice": "12.34"}],
                    "currency": "INR",
                    "taxRate": "18",
                },
            )
            result["retrieved"] = await call_tool(
                "get_invoice", {"invoiceId": result["created"]["id"]}
            )
        if invoice_id:
            result["retrieved"] = await call_tool("get_invoice", {"invoiceId": invoice_id})
        print(json.dumps(result, separators=(",", ":")))


async def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--transport", choices=("http", "stdio"), default="http")
    parser.add_argument(
        "--principal",
        choices=("alice", "bob", "tenantB", "viewer", "invalid", "expired", "missing"),
        default="alice",
    )
    parser.add_argument("--create-invoice", action="store_true")
    parser.add_argument("--list-invoices", action="store_true")
    parser.add_argument("--get-invoice")
    args = parser.parse_args()

    runtime = json.loads(RUNTIME_FILE.read_text())
    token = os.environ.get("MCP_ACCESS_TOKEN") or runtime["tokens"].get(args.principal, "")
    global CLIENT_TOKEN
    CLIENT_TOKEN = token
    if args.transport == "http":
        headers = {"Authorization": f"Bearer {token}"} if token else {}
        async with httpx2.AsyncClient(headers=headers) as http_client:
            transport = streamable_http_client(runtime["endpoint"], http_client=http_client)
            await run_client(transport, args.create_invoice, args.list_invoices, args.get_invoice)
    else:
        stdio_env = {**runtime["stdioEnv"]}
        if token:
            stdio_env["MCP_STDIO_ACCESS_TOKEN"] = token
        else:
            stdio_env.pop("MCP_STDIO_ACCESS_TOKEN", None)
        parameters = StdioServerParameters(
            command=os.environ.get("NODE", "node"),
            args=[str(ROOT / "dist/stdio.js")],
            env=stdio_env,
            cwd=str(ROOT),
        )
        await run_client(stdio_client(parameters), args.create_invoice, args.list_invoices, args.get_invoice)


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except Exception as error:
        def describe(exception: BaseException) -> str:
            if isinstance(exception, BaseExceptionGroup):
                return "; ".join(describe(item) for item in exception.exceptions)
            return f"{type(exception).__name__}: {exception}"

        message = describe(error)
        if CLIENT_TOKEN:
            message = message.replace(CLIENT_TOKEN, "[redacted]")
        print(f"MCP client request failed: {message}", file=sys.stderr)
        raise SystemExit(1) from None
