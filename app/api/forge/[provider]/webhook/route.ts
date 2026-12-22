/** Webhooks from a forge. The signature is the only authentication. */
// TODO(seam:forge)
export function POST(): Response {
  return Response.json({ error: "not_implemented" }, { status: 501 })
}
