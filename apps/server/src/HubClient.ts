import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import { HubRpcs } from "@hub/contracts/rpc";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";

import type { Found } from "./Service.ts";

/** Talks to a hub on this computer, for the commands. Make sure first that it has the key. */
export const connect = Effect.fnUntraced(function* ({ endpoint, key }: Found) {
  const at = "port" in endpoint ? `127.0.0.1:${endpoint.port}` : "localhost";
  // Built by itself, so that the connection stays open until the last answer.
  const connection = yield* Layer.build(
    RpcClient.layerProtocolHttp({
      url: `http://${at}/api/rpc`,
      transformClient: HttpClient.mapRequest(HttpClientRequest.bearerToken(key)),
    }).pipe(
      Layer.provide(RpcSerialization.layerJson),
      Layer.provide(NodeHttpClient.layerUndiciOptions("port" in endpoint ? {} : { connect: { socketPath: endpoint.socketPath } })),
    ),
  );
  return yield* RpcClient.make(HubRpcs).pipe(Effect.provide(connection));
});
