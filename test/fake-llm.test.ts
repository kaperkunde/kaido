import { expect, it } from "vitest"

import { createFakeLlm } from "./fake-llm"

it("answers after a time in which this thread did nothing else", async () => {
  const llm = await createFakeLlm({ fallbackText: "OK" })
  const ask = async () => {
    const response = await fetch(`${llm.baseURL}/chat/completions`, {
      method: "POST",
      body: "{}",
    })
    await response.text()
    return response.status
  }
  expect(await ask()).toBe(200)
  // The client first has to put the connection back, or it opens another one.
  await new Promise((resolve) => setTimeout(resolve, 50))
  // Node keeps an idle connection for five seconds, and one more.
  const until = Date.now() + 6500
  while (Date.now() < until);
  expect(await ask()).toBe(200)
  await llm.close()
})
