import * as Layer from "effect/Layer";

import * as Auth from "./Auth.ts";
import * as Handlers from "./Handlers.ts";
import * as Http from "./Http.ts";
import * as Links from "./Links.ts";
import * as Maintenance from "./Maintenance.ts";
import * as Migrations from "./Migrations.ts";
import * as Records from "./Records.ts";

/**
 * The backend without a host. A host adds a database, an object store, an HTTP client, its identity,
 * a way to announce changes and the device handlers.
 */
export const layerServices = Layer.mergeAll(Links.layer, Maintenance.layer, Auth.layer).pipe(
  Layer.provideMerge(Records.layer),
  Layer.provideMerge(Migrations.layer),
);

export const layerRoutes = Http.layer.pipe(Layer.provide(Handlers.layerCore));
