import { handleDocs } from "@/lib/core/fix/topics"

/** The rules that a session looks up when it needs them. */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ topic: string }> },
): Promise<Response> {
  return handleDocs(request, (await params).topic)
}
