import { createFakeEmbeddings } from "@/lib/core/embeddings/fake"
import type { MailMessage } from "@/lib/core/contracts/seams"
import { overrides, resetOverrides } from "@/lib/core/overrides"

import { fakeFixer } from "./fake-fixer"
import { fakeForge } from "./fake-forge"

export { createFakeEmbeddings as fakeEmbeddings, fakeFixer, fakeForge }
export { createFakeLlm, useLlmEnv } from "./fake-llm"
export { resetOverrides }

/** Every outside thing replaced at once. Call resetOverrides() afterwards. */
export function useFakes() {
  const fakes = {
    embeddings: createFakeEmbeddings(),
    fixer: fakeFixer(),
    forge: fakeForge(),
    mail: [] as MailMessage[],
  }
  overrides.embeddings = fakes.embeddings
  overrides.fixer = fakes.fixer
  overrides.forge = fakes.forge
  overrides.mail = async (message) => {
    fakes.mail.push(message)
  }
  return fakes
}
