import { handleMcp, type McpCaller } from "@/lib/core/mcp"

/** One JSON-RPC request through the real MCP handler. */
export async function mcpRequest(
  caller: McpCaller,
  method: string,
  params: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const response = await handleMcp(
    new Request("http://localhost/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
    caller,
  )
  const body = await response.text()
  const json = body.startsWith("{") ? body : body.split("data: ")[1]
  const parsed = JSON.parse(json ?? "{}") as {
    result?: Record<string, unknown>
    error?: { message: string }
  }
  if (parsed.error) throw new Error(parsed.error.message)
  return parsed.result ?? {}
}

export function mcpCall(
  caller: McpCaller,
  name: string,
  args: Record<string, unknown> = {},
) {
  return mcpRequest(caller, "tools/call", { name, arguments: args })
}
