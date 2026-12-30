import type { Change } from "@hub/contracts/model";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type { SqlError } from "effect/sql/SqlError";

import { Records } from "./Records.ts";

const MAX_PAGE_BYTES = 512 * 1024;

const named: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

const decodeEntities = (text: string): string =>
  text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, entity: string) => {
    if (!entity.startsWith("#")) return named[entity.toLowerCase()] ?? whole;
    const code = /^#x/i.test(entity) ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });

export const titleFromHtml = (html: string): string | undefined => {
  const title = /<title[^>]*>([^<]*)<\/title>/i.exec(html)?.[1];
  const clean = title === undefined ? "" : decodeEntities(title).replace(/\s+/g, " ").trim();
  return clean === "" ? undefined : clean.slice(0, 300);
};

/** Gives a task that is only a link the name of the page it points to. */
export class Links extends Context.Service<
  Links,
  { readonly nameTask: (taskId: string) => Effect.Effect<void, SqlError> }
>()("@hub/server-core/Links") {}

const make = Effect.gen(function* () {
  const records = yield* Records;
  const client = (yield* HttpClient.HttpClient).pipe(HttpClient.followRedirects(5));

  const pageTitle = Effect.fn("Links.pageTitle")(function* (url: string) {
    const response = yield* client.execute(
      HttpClientRequest.get(url).pipe(
        HttpClientRequest.setHeaders({ accept: "text/html", "user-agent": "Mozilla/5.0 (compatible; Hub)" }),
      ),
    );
    if (response.status >= 400 || !(response.headers["content-type"] ?? "").includes("html")) return undefined;
    let seen = 0;
    const html = yield* response.stream.pipe(
      Stream.takeWhile((chunk) => {
        const wanted = seen < MAX_PAGE_BYTES;
        seen += chunk.byteLength;
        return wanted;
      }),
      Stream.decodeText(),
      Stream.mkString,
    );
    return titleFromHtml(html);
  }, Effect.scoped, Effect.timeout("10 seconds"));

  const nameTask = Effect.fn("Links.nameTask")(function* (taskId: string) {
    const before = (yield* records.load(["task"])).task.get(taskId);
    const url = before?.links[0];
    if (before === undefined || url === undefined || before.title !== url) return;
    // A page we can't read keeps its address as the name.
    const title = Option.getOrUndefined(yield* Effect.option(pageTitle(url)));
    if (title === undefined) return;
    yield* records.act(["task"], (state): ReadonlyArray<Change> =>
      state.task.get(taskId)?.title === url ? [{ kind: "task", id: taskId, fields: { title } }] : [],
    );
  });

  return Links.of({ nameTask });
});

export const layer = Layer.effect(Links, make);
