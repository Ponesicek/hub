import * as Layer from "effect/Layer";

import * as Agents from "./Agents.ts";
import * as Auth from "./Auth.ts";
import * as Handlers from "./Handlers.ts";
import * as Home from "./Home.ts";
import * as Http from "./Http.ts";
import * as Identity from "./Identity.ts";
import * as Links from "./Links.ts";
import * as Maintenance from "./Maintenance.ts";
import * as Migrations from "./Migrations.ts";
import * as Records from "./Records.ts";
import * as Share from "./Share.ts";

/**
 * The backend without a host. A host adds a database, an object store, an HTTP client, its identity,
 * a way to announce changes and the device handlers.
 */
export const layerServices = Layer.mergeAll(Links.layer, Maintenance.layer, Agents.layer, Home.layerLocal).pipe(
  Layer.provideMerge(Layer.mergeAll(Auth.layer, Identity.layer)),
  Layer.provideMerge(Records.layer),
  Layer.provideMerge(Migrations.layer),
);

export const layerRoutes = Layer.mergeAll(Http.layer.pipe(Layer.provide(Handlers.layerCore)), Share.layer);
