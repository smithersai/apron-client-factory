import { Agent, AgentAction, Budget, QuotaPolicy, ScriptedJudge, Seat, SeatResolver } from "@smthrs/agent"
import * as Model from "@smthrs/model/Model"
import * as ModelEvent from "@smthrs/model/ModelEvent"
import * as Registry from "@smthrs/registry/Registry"
import { Effect, Layer, Option, Stream } from "effect"

export function offline(requests, reply = id => "summary " + id) {
  return textHost((request, id) => {
    requests.push(JSON.stringify([request.system, request.messages]))
    return reply(id)
  })
}

// CLI adapters supply plain text. The model has no tools or filesystem access.
// Encode the entire reply as data, never interpolate it as executable code.
function textSeat(respond, routeId) {
  let sequence = 0
  const model = Model.make({
    stream: (request) =>
      Stream.unwrap(Effect.promise(async () => {
        const id = String(++sequence)
        const reply = await respond(request, id)
        return Stream.fromIterable([
          ModelEvent.ModelEvent.TextStart({ type: "text-start", id }),
          ModelEvent.ModelEvent.TextDelta({
            type: "text-delta",
            id,
            text: "```cell\nctx.done(" + JSON.stringify(reply) + ")\n```"
          }),
          ModelEvent.ModelEvent.TextEnd({ type: "text-end", id }),
          ModelEvent.ModelEvent.Settle({ type: "settle", stopReason: "stop" })
        ])
      }))
  })
  return SeatResolver.layer({
    resolve: (id) =>
      Effect.succeed(
        Seat.make({
          id,
          modelId: Seat.modelIdOf(id),
          model,
          contextWindowTokens: 200000,
          route: {
            prepare: () =>
              Effect.succeed({
                routeId,
                protocolId: "offline",
                method: "POST",
                url: "https://example.invalid",
                publicHeaders: {},
                body: new TextEncoder().encode("{}"),
                bodyText: "{}"
              })
          }
        })
      )
  })
}

// AgentAction captures its resolver at layer construction. The closure carries
// the declared owner even when two concurrent actions use identical prompts.
export function bindAuthor(job, respond, routeId = "offline") {
  const seats = textSeat((request, id) => respond(job, request, id), routeId)
  return job.layer.pipe(Layer.provide(seats))
}

export function textHost(respond, routeId = "offline", modelCallMs) {
  const seats = textSeat(respond, routeId)
  const registry = Registry.makeNoop({
    list: () => Effect.succeed([]),
    visible: () => Effect.succeed([]),
    getOption: () => Effect.succeed(Option.none())
  })
  return Layer.mergeAll(
    AgentAction.layerHost({ registry, modelCallMs, limits: { calls: 8 }, capabilityEnvelope: [], maxFrames: 3 }),
    seats,
    Agent.layer,
    Agent.layerDefaults,
    ScriptedJudge.layer
  ).pipe(Layer.provideMerge(Layer.merge(Budget.layerUnbounded(), QuotaPolicy.layerUnclassified())))
}
