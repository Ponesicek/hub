/** Everything a document can hold, as Plate plugins. All of it can be written as Markdown. */
import {
  BlockquoteRules,
  BoldRules,
  BulletedListRules,
  CodeBlockRules,
  CodeRules,
  DetailsPlugin,
  DetailsSummaryPlugin,
  HeadingRules,
  HorizontalRuleRules,
  ItalicRules,
  LinkRules,
  MarkComboRules,
  OrderedListRules,
  PLUGINS,
  StrikethroughRules,
  TaskListRules,
  TrailingBlockPlugin,
  domElementSpecFacet,
  domLeafSpecFacet,
  editingRuleFacet,
  keymap,
  provide,
  slotFacet,
} from "platejs";
import { HtmlPlugin } from "platejs/html";
import { ReferencePlugin } from "platejs/labs/reference";
import { MarkdownPlugin } from "platejs/markdown";
import { ImagePlugin } from "platejs/media";
import {
  BlockquotePlugin,
  BoldPlugin,
  CodeBlockPlugin,
  CodePlugin,
  HeadingPlugin,
  HorizontalRulePlugin,
  IndentPlugin,
  ItalicPlugin,
  LinkPlugin,
  ListPlugin,
  ParagraphPlugin,
  StrikethroughPlugin,
  TextAlignPlugin,
  definePlugin,
  nodeView,
} from "platejs/react";
import { TableCellPlugin, TablePlugin, TableRowPlugin } from "platejs/table/react";
import remarkGfm from "remark-gfm";

import { CodeBlock, HubLink, ListLine, Picture, Section, SectionTitle, Table, TableCell, TableRow, WebLink, codeSpec, headingSpec, paragraphSpec, quoteSpec, ruleSpec } from "./blocks.tsx";
import { FloatingToolbar } from "./FloatingToolbar.tsx";
import { HubTaskKit, remarkHubTask } from "./hub-task.tsx";
import { LinkMenu, SlashMenu } from "./menus.tsx";

const view = (type: string, component: unknown) => nodeView({ component: component as never, hydrate: "eager", type });
const looks = (type: string, renderer: (element: never) => unknown) => provide(domElementSpecFacet, { renderer: renderer as never, type });

const inLists = [PLUGINS.paragraph, PLUGINS.heading, PLUGINS.blockquote, PLUGINS.codeBlock, PLUGINS.details, PLUGINS.image];

interface Writer {
  readonly extensions?: ReadonlyArray<Writer>;
  readonly handlers?: Record<string, ((...args: ReadonlyArray<unknown>) => string) | undefined>;
}
const tableWriter = (writers: ReadonlyArray<Writer>): ((...args: ReadonlyArray<unknown>) => string) | undefined =>
  writers.map((writer) => writer.handlers?.["table"] ?? tableWriter(writer.extensions ?? [])).findLast((found) => found !== undefined);

/** Writes `| --- |` under a table's head. Without this it would be `| - |`, which some readers don't accept. */
function remarkTableRule(this: { data: () => unknown }) {
  const writers = (this.data() as { toMarkdownExtensions?: Array<Writer> }).toMarkdownExtensions;
  const write = writers === undefined ? undefined : tableWriter(writers);
  if (write === undefined) return;
  writers?.push({
    handlers: {
      table: (...args) =>
        write(...args)
          .split("\n")
          .map((line, index) => (index === 1 ? line.replaceAll(/-+/g, (dashes) => dashes.padEnd(3, "-")) : line))
          .join("\n"),
    },
  });
}

const surface = (key: string, component: unknown, name: "afterEditable" | "caret") =>
  definePlugin({ key, build: () => [provide(slotFacet, { component: component as never, name, pluginKey: key })] });

export const documentKit = [
  ParagraphPlugin,
  looks(ParagraphPlugin.key, () => paragraphSpec),
  HeadingPlugin.configure({ inputRules: [HeadingRules.markdown()] }),
  looks(HeadingPlugin.key, headingSpec),
  provide(editingRuleFacet, { break: { empty: "reset", splitReset: true }, pluginKey: HeadingPlugin.key, type: HeadingPlugin.key }),
  BlockquotePlugin.configure({ inputRules: [BlockquoteRules.markdown()] }),
  looks(BlockquotePlugin.key, () => quoteSpec),
  HorizontalRulePlugin.configure({ inputRules: [HorizontalRuleRules.markdown()] }),
  looks(HorizontalRulePlugin.key, () => ruleSpec),

  BoldPlugin.configure({ inputRules: [BoldRules.markdown({ variant: "*" }), BoldRules.markdown({ variant: "_" }), MarkComboRules.markdown({ variant: "boldItalic" })] }),
  ItalicPlugin.configure({ inputRules: [ItalicRules.markdown({ variant: "*" }), ItalicRules.markdown({ variant: "_" })] }),
  StrikethroughPlugin.configure({ inputRules: [StrikethroughRules.markdown()] }),
  CodePlugin.configure({ inputRules: [CodeRules.markdown() as never] }),
  provide(domLeafSpecFacet, (leaf: Readonly<Record<string, unknown>>) => (leaf[CodePlugin.key] === true ? codeSpec : {})),
  keymap(StrikethroughPlugin.key, { toggle: { keys: "mod+shift+x" } } as never),
  keymap(CodePlugin.key, { toggle: { keys: "mod+e" } } as never),

  IndentPlugin.configure({ initialState: { offset: 24 }, targetPlugins: [...inLists, PLUGINS.horizontalRule] } as never),
  ListPlugin.configure({
    inputRules: [
      BulletedListRules.markdown({ variant: "-" }),
      BulletedListRules.markdown({ variant: "*" }),
      OrderedListRules.markdown({ variant: "." }),
      OrderedListRules.markdown({ variant: ")" }),
      TaskListRules.markdown({ checked: false }),
      TaskListRules.markdown({ checked: true }),
    ],
    targetPlugins: inLists,
  } as never),
  provide(slotFacet, { component: ListLine as never, name: "wrapNodeChildren", pluginKey: ListPlugin.key }),
  ...HubTaskKit,

  LinkPlugin.configure({ inputRules: [LinkRules.markdown(), LinkRules.autolink({ variant: "paste" }), LinkRules.autolink({ variant: "space" }), LinkRules.autolink({ variant: "break" })] }),
  view(LinkPlugin.key, WebLink),
  ReferencePlugin.configure({ initialState: { markdownFormat: "wikilink" } } as never),
  view(ReferencePlugin.key, HubLink),

  CodeBlockPlugin.configure({ inputRules: [CodeBlockRules.markdown()] } as never),
  view(CodeBlockPlugin.key, CodeBlock),
  // The hub's own pictures have an address without a host.
  ImagePlugin.configure({ initialState: { isUrl: (url: string) => /^(\/api\/files\/[0-9a-f]{64}$|https?:\/\/)/.test(url) } } as never),
  view(ImagePlugin.key, Picture),
  TextAlignPlugin.configure({ targetPlugins: [PLUGINS.paragraph] } as never),
  TablePlugin,
  view(TablePlugin.key, Table),
  TableRowPlugin,
  view(TableRowPlugin.key, TableRow),
  TableCellPlugin,
  view(TableCellPlugin.key, TableCell),
  DetailsSummaryPlugin,
  view(DetailsSummaryPlugin.key, SectionTitle),
  DetailsPlugin,
  view(DetailsPlugin.key, Section),

  HtmlPlugin,
  TrailingBlockPlugin,
  surface("slashMenu", SlashMenu, "afterEditable"),
  surface("linkMenu", LinkMenu, "afterEditable"),
  surface("floatingToolbar", FloatingToolbar, "caret"),
  MarkdownPlugin.configure({
    initialState: {
      remarkStringifyOptions: { bullet: "-", emphasis: "*" },
      remarkPlugins: [[remarkGfm, { tablePipeAlign: false }], remarkTableRule, remarkHubTask],
    },
  } as never),
] as const;
