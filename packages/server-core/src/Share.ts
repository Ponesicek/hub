import { currentVersions, picturesIn, sharedMarkdown, titleOf } from "@hub/domain/notes";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { micromark } from "micromark";
import { gfm, gfmHtml } from "micromark-extension-gfm";

import { LocalHome } from "./Home.ts";
import { pictureType } from "./Http.ts";
import { ObjectStore } from "./ObjectStore.ts";
import { Records } from "./Records.ts";

/**
 * The page behind a shared link. It stands at the same address as the hub, where you're signed in, so
 * nothing in a document may act for you when you open your own link: there are no scripts, and the
 * browser treats the page as a site of its own. What it shows is decided again for every request.
 */
const headers = {
  "content-security-policy":
    "sandbox allow-popups allow-popups-to-escape-sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'self'; form-action 'none'; frame-ancestors 'none'",
  // A link that was turned off has to stop working at once, and its address is the secret.
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "x-robots-tag": "noindex",
};

/**
 * For an HTML document. Its scripts run, because without them it's often empty. They're in a site of
 * their own, as above, so they can't use your sign-in, and nothing can be loaded or sent.
 * `page.html` in the web client has the same rules for the same page inside the hub.
 */
const pageHeaders = {
  ...headers,
  "content-security-policy":
    "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

const STYLE = `
:root{color-scheme:light dark;--fg:light-dark(#1b1c1f,#e8e9ec);--mid:light-dark(#5c5f66,#a3a6ae);--line:light-dark(#e3e4e8,#2c2e33);--bg:light-dark(#fff,#111214)}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.65 Inter,system-ui,sans-serif}
main{max-width:46rem;margin:0 auto;padding:4rem 1.5rem 6rem;overflow-wrap:break-word}
h1,h2,h3,h4{line-height:1.25;letter-spacing:-.015em;margin:2em 0 .5em}main>h1:first-child{margin-top:0;font-size:2rem}h1{font-size:1.6rem}h2{font-size:1.3rem}h3{font-size:1.1rem}
p,ul,ol,blockquote,table,pre,details{margin:0 0 1em}a{color:inherit;text-underline-offset:3px}img{max-width:100%;border-radius:8px}
code{font:.875em ui-monospace,Menlo,monospace}pre{overflow-x:auto;padding:1rem;border:1px solid var(--line);border-radius:8px}
blockquote{padding-left:1rem;border-left:3px solid var(--line);color:var(--mid)}hr{border:0;border-top:1px solid var(--line);margin:2em 0}
table{display:block;overflow-x:auto;border-collapse:collapse}th,td{border:1px solid var(--line);padding:.4rem .7rem;text-align:left;vertical-align:top}
li:has(>input),li:has(>p>input){list-style:none;margin-left:-1.4em}summary{cursor:pointer;font-weight:600}
@media(max-width:600px){main{padding-top:2rem}}`;

const escape = (text: string) => text.replace(/[&<>"]/g, (letter) => `&#${letter.charCodeAt(0)};`);

/** All HTML in a text is shown as text, except the marks of a section that folds, which the editor writes. */
const withSections = (html: string): string =>
  html
    .split(/(<pre>[\s\S]*?<\/pre>)/)
    .map((part, index) =>
      index % 2 === 1
        ? part
        : part
            .replace(/^&lt;details(?: open(?:=&quot;&quot;)?)?&gt;/gm, "<details open>")
            .replace(/^(<details open>)?\s*&lt;summary&gt;(.*?)&lt;\/summary&gt;/gm, "$1<summary>$2</summary>")
            .replace(/^&lt;\/details&gt;/gm, "</details>"),
    )
    .join("");

export const toHtml = (markdown: string): string => withSections(micromark(markdown, { extensions: [gfm()], htmlExtensions: [gfmHtml()] }));

const page = (title: string, body: string, status = 200) =>
  HttpServerResponse.text(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><base target="_blank"><title>${escape(title)}</title><style>${STYLE}</style></head><body><main><h1>${escape(title)}</h1>${body}</main></body></html>`,
    { status, contentType: "text/html; charset=utf-8", headers },
  );
/**
 * An HTML document as its author wrote it, with what it may have left out. The browser puts these
 * in its head, wherever that starts, and skips a second doctype.
 */
const wholePage = (title: string, html: string) =>
  HttpServerResponse.text(
    `<!doctype html>${/<meta[^>]+viewport/i.test(html) ? "" : '<meta name="viewport" content="width=device-width,initial-scale=1">'}${/<title[\s>]/i.test(html) ? "" : `<title>${escape(title)}</title>`}${html}`,
    { contentType: "text/html; charset=utf-8", headers: pageHeaders },
  );
const gone = page("This link doesn’t work any more", "<p>Whoever gave it to you may have turned it off.</p>", 404);
const noPicture = HttpServerResponse.empty({ status: 404, headers });

export const layer = HttpRouter.use(
  Effect.fnUntraced(function* (router) {
    const home = yield* LocalHome;
    const records = yield* Records;
    const objects = yield* ObjectStore;

    /** The document as it is now, if the link still stands. */
    const shared = Effect.gen(function* () {
      const { token = "" } = yield* HttpRouter.params;
      const noteId = /^[0-9a-z]{32}$/.test(token) ? yield* home.sharedNote(token) : undefined;
      if (noteId === undefined) return undefined;
      const state = yield* records.load(["note", "noteVersion", "task", "project"]);
      const note = state.note.get(noteId);
      if (note === undefined || note.deletedAt !== null) return undefined;
      if (note.projectId !== null && (state.project.get(note.projectId)?.deletedAt ?? null) !== null) return undefined;
      const [newest] = currentVersions([...state.noteVersion.values()].filter((version) => version.noteId === noteId));
      return { token, state, title: titleOf(note), format: note.format, body: newest?.body ?? "" };
    });

    yield* router.add(
      "GET",
      "/s/:token",
      Effect.gen(function* () {
        const found = yield* shared;
        if (found === undefined) return gone;
        if (found.format === "html") return wholePage(found.title, found.body);
        return page(found.title, toHtml(sharedMarkdown(found.state, found.body, (hash) => `/s/${found.token}/${hash}`)));
      }).pipe(Effect.catchTags({ SqlError: () => Effect.succeed(gone) })),
    );
    yield* router.add(
      "GET",
      "/s/:token/:hash",
      Effect.gen(function* () {
        const { hash = "" } = yield* HttpRouter.params;
        const found = yield* shared;
        // Pictures go by what's in them, so one of another document would be found too.
        if (found === undefined || !picturesIn(found.body).includes(hash)) return noPicture;
        const picture = yield* objects.get(`files/${hash}`);
        const type = Option.isSome(picture) ? pictureType(picture.value) : undefined;
        return Option.isNone(picture) || type === undefined ? noPicture : HttpServerResponse.uint8Array(picture.value, { contentType: type, headers });
      }).pipe(Effect.catchTags({ SqlError: () => Effect.succeed(noPicture), ObjectStoreError: () => Effect.succeed(noPicture) })),
    );
  }),
);
