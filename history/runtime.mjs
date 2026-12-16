// Local Smithers runtime. The generation journal and release artifacts use disk.
import { FlowEngine } from "@smthrs/engine"
import { Action, Flow } from "@smthrs/flow"
import { Layer } from "effect"
import * as Digest from "effect/crypto/Digest"
import * as SecureRandom from "effect/crypto/SecureRandom"
export const memory = Layer.mergeAll(
  FlowEngine.layerMemory,
  Action.layerImplementations,
  Flow.layerExecutionIds(Flow.derived),
  Digest.layerWebCrypto,
  SecureRandom.layerWebCrypto
)
