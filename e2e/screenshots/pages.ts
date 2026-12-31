import path from "node:path"

import { expect, test } from "@playwright/test"

import { DEMO_PATHS } from "@/test/demo"

const asked = (process.env.SCREENSHOT_PATHS ?? "").split("\n").filter(Boolean)

const fileName = (url: string) =>
  url.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "") || "home"

for (const url of asked.length > 0 ? asked : DEMO_PATHS) {
  test(url, async ({ page }, { project }) => {
    const response = await page.goto(url)
    expect(response?.status(), `${url} answers`).toBe(200)
    await page.waitForLoadState("networkidle")
    // The button of `next dev` is not Kaido's.
    await page.addStyleTag({ content: "nextjs-portal { display: none }" })
    // As tall as the page, so that the bars stay at its edges.
    const height = await page.evaluate(
      () => document.documentElement.scrollHeight,
    )
    const { width } = page.viewportSize()!
    await page.setViewportSize({ width, height })
    await page.screenshot({
      path: path.join(
        project.outputDir,
        `${fileName(url)}-${project.name}.png`,
      ),
    })
  })
}
