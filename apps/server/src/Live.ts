import { needsKey } from "@hub/server-core/Http";
import { Announcer } from "@hub/server-core/Server";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

/** The newest change, for browsers over a socket and for the workers in this process. */
export class Live extends Context.Service<
  Live,
  {
    readonly heads: Stream.Stream<number>;
    /** Waits until everyone who listens from outside has to connect again. */
    readonly hungUp: Effect.Effect<void>;
  }
>()("@hub/server/Live") {}

export const layer = Layer.effectContext(
  Effect.gen(function* () {
    const head = yield* SubscriptionRef.make(0);
    const hangUps = yield* SubscriptionRef.make(0);
    return Context.make(Announcer, {
      announce: (value: number) => SubscriptionRef.set(head, value),
      hangUp: SubscriptionRef.update(hangUps, (count) => count + 1),
    }).pipe(
      Context.add(Live, {
        heads: SubscriptionRef.changes(head),
        // The first is how many there were before.
        hungUp: SubscriptionRef.changes(hangUps).pipe(Stream.drop(1), Stream.take(1), Stream.runDrain),
      }),
    );
  }),
);

/** Each message only says how far the server is. The browser pulls what it doesn't have. */
export const layerRoutes = HttpRouter.use(
  Effect.fnUntraced(function* (router) {
    const live = yield* Live;
    yield* router.add(
      "GET",
      "/api/live",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const socket = yield* request.upgrade;
        const { pull } = yield* socket.reader;
        const writer = yield* socket.writer;
        const send = Stream.runForEach(live.heads, (value) => writer.write(JSON.stringify({ head: value })));
        yield* Effect.raceAll([send, Effect.forever(pull), live.hungUp]).pipe(Effect.ignore);
        return HttpServerResponse.empty();
      }).pipe(Effect.scoped, Effect.catchTags({ HttpServerError: () => Effect.succeed(HttpServerResponse.empty({ status: 400 })), SocketError: () => Effect.succeed(HttpServerResponse.empty()) })),
    );
    // The same for the desktop app's window, which can't open a socket: it has no port to connect to.
    yield* router.add(
      "GET",
      "/api/live-stream",
      HttpServerResponse.stream(
        Stream.merge(live.heads.pipe(Stream.map((value) => JSON.stringify({ head: value }))), Stream.tick("20 seconds").pipe(Stream.as(""))).pipe(
          Stream.interruptWhen(live.hungUp),
          Stream.map((text) => `${text}\n`),
          Stream.encodeText,
        ),
        { contentType: "application/x-ndjson", headers: { "cache-control": "no-store" } },
      ),
    );
  }),
).pipe(Layer.provide(needsKey));
