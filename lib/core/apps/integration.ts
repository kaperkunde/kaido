import { absolute, paths } from "@/lib/core/urls"

/**
 * What a coding agent needs to wire an app to Kaido. Nothing secret: the key
 * is created with create_api_key.
 */

export const KEY_ENV = "KAIDO_API_KEY"

function widget(intake: string): string {
  return `// 1. Server route in your app. The key stays on the server.
export async function POST(request) {
  const { text } = await request.json()
  const user = await currentUser(request) // your own sign-in
  const response = await fetch("${intake}", {
    method: "POST",
    headers: {
      authorization: \`Bearer \${process.env.${KEY_ENV}}\`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      reporter: user.id, // your stable id for them
      email: user.email,
      emailTrusted: user.emailVerified,
      text,
    }),
  })
  return new Response(null, { status: response.ok ? 204 : 502 })
}

// 2. The form, in the browser.
const form = document.querySelector("#feedback")
form.addEventListener("submit", async (event) => {
  event.preventDefault()
  const text = new FormData(form).get("text")
  const response = await fetch("/api/feedback", {
    method: "POST",
    body: JSON.stringify({ text }),
  })
  if (response.ok) form.reset()
})`
}

export function integrationInstructions(appSlug?: string) {
  const intake = absolute(paths.apiReports())
  return {
    openapi: absolute(paths.openapi()),
    intake: `POST ${paths.apiReports()}`,
    intakeUrl: intake,
    keyEnv: KEY_ENV,
    widget: widget(intake),
    steps: [
      appSlug
        ? `Use the app "${appSlug}".`
        : "Create the app with create_app, or pick one from list_apps.",
      `If people run the software themselves, it cannot hold a key. Ask the person first whether to open this: with portalEnabled and portalKeyless turned on in update_app_settings, the app gets a public page, and anyone on the internet can file reports there and through the API, without signing in. Then send reports to ${absolute(paths.apiAppReports("{org}", "{app}"))} as the OpenAPI document describes, and skip the key, the environment and the widget.`,
      "Create a key with create_api_key. It is shown once.",
      `Put the key in your server's environment as ${KEY_ENV}, never in the browser or the repository.`,
      "Add the server route and the form from `widget`.",
      "If you send a report again after a failure, give each try the same Idempotency-Key header, one per report.",
      "Optional: set a webhook URL with update_app_settings, and get its signing secret with rotate_webhook_secret.",
      "Send a test report and check it arrives.",
    ],
  }
}
