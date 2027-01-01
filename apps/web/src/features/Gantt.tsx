/** A project's tasks on a time line, with a bar for the days each is planned for. */
import type { Period } from "@hub/contracts/model";
import { addDays, addMonths, daysBetween, earliest, latest, startOfWeek } from "@hub/domain/days";
import type { Gantt as GanttData, GanttTask } from "@hub/domain/gantt";
import { labelsIn } from "@hub/domain/labels";
import type { Rec } from "@hub/domain/state";
import { placeOf, plannedParts, progressOf } from "@hub/domain/tasks";
import type { ProjectRec } from "@hub/domain/views";
import { useSearch } from "@tanstack/react-router";
import { ChevronRight, ZoomIn, ZoomOut } from "lucide-react";
import { memo, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from "react";

import { IconButton } from "~/components/icon-button.tsx";
import { LabelDot } from "~/components/label-chip.tsx";
import { colorOf } from "~/components/project-mark.tsx";
import { ProgressIcon, StatusIcon } from "~/components/status-icon.tsx";
import { Button } from "~/components/ui/button.tsx";

import { planTask } from "../actions.ts";
import { useHubState, useToday } from "../hub.ts";
import { followRow, keepCursor, noTaskOpen } from "../ui/cursor.ts";
import { count, daysLabel, longDay, monthName, monthWithYear } from "../ui/format.ts";
import { useKeys } from "../ui/keys.ts";
import { makeCell } from "../ui/store.ts";
import { folded, toggleFold } from "./TaskList.tsx";
import { TaskMenuArea } from "./TaskMenu.tsx";
import { StatusButton, useOpenTask } from "./TaskRow.tsx";

/** How wide a day is, and what the lower line of the header counts. From far away to close by. */
const zooms = [
  { day: 5, unit: "month" },
  { day: 15, unit: "week" },
  { day: 34, unit: "day" },
] as const;
type Zoom = (typeof zooms)[number];

const ZOOM = "hub.gantt.zoom";
const zoomCell = makeCell(Number(localStorage.getItem(ZOOM) ?? 1));
const setZoom = (index: number): void => {
  localStorage.setItem(ZOOM, String(index));
  zoomCell.set(index);
};

/** A plan can't stretch the chart further than this, for example with a typing mistake in the year. */
const DAYS_BACK = 730;
const DAYS_AHEAD = 1095;
/** Room around what's planned, in pixels, so that the chart fills a wide window too. */
const ROOM_BEFORE = 600;
const ROOM_AFTER = 2400;

/** The first column, which stays while you scroll through time. */
const side = "w-65 max-md:w-36";
const besideSide = "left-65 max-md:left-36";

/** The days the chart shows: whole weeks around today and everything that's planned. */
const rangeOf = (days: ReadonlyArray<string>, today: string, { day }: Zoom) => {
  const first = latest(days.reduce(earliest, today), addDays(today, -DAYS_BACK));
  const last = earliest(days.reduce(latest, today), addDays(today, DAYS_AHEAD));
  const start = startOfWeek(addDays(first, -Math.ceil(ROOM_BEFORE / day)));
  return { start, length: Math.ceil((daysBetween(start, last) + ROOM_AFTER / day) / 7) * 7 };
};

interface Scale {
  readonly start: string;
  /** In days. */
  readonly length: number;
  readonly zoom: Zoom;
}

interface Segment {
  readonly day: string;
  readonly at: number;
  readonly days: number;
}

/** Cuts the chart into pieces that each start where `next` says. */
const cut = ({ start, length }: Scale, first: string, next: (day: string) => string): ReadonlyArray<Segment> => {
  const pieces: Array<Segment> = [];
  for (let day = first; daysBetween(start, day) < length; day = next(day)) {
    const at = Math.max(0, daysBetween(start, day));
    pieces.push({ day, at, days: Math.min(length, daysBetween(start, next(day))) - at });
  }
  return pieces;
};
const monthsIn = (scale: Scale) => cut(scale, `${scale.start.slice(0, 7)}-01`, (day) => addMonths(day, 1));
const yearsIn = (scale: Scale) => cut(scale, `${scale.start.slice(0, 4)}-01-01`, (day) => addMonths(day, 12));

/** The months, and under them the weeks or days. */
const TimeHeader = memo(({ start, length, unit, day, today }: { readonly start: string; readonly length: number; readonly today: string } & Zoom) => {
  const scale: Scale = { start, length, zoom: { day, unit } as Zoom };
  const isMonths = unit === "month";
  const lower = isMonths ? monthsIn(scale) : cut(scale, start, (each) => addDays(each, unit === "week" ? 7 : 1));
  return (
    <div className="relative h-12 shrink-0 text-xs text-fg-3" style={{ width: length * day }}>
      {(isMonths ? yearsIn(scale) : monthsIn(scale)).map((piece) => (
        <div key={piece.day} className="absolute top-0 h-6 border-l" style={{ left: piece.at * day, width: piece.days * day }}>
          <span className={`sticky ${besideSide} inline-block max-w-full truncate px-1.5 leading-6 font-medium text-fg-2`}>{isMonths ? piece.day.slice(0, 4) : monthWithYear(piece.day)}</span>
        </div>
      ))}
      {lower.map((piece) => (
        <div key={piece.day} className={`absolute top-6 h-6 truncate leading-6 tabular-nums ${unit === "day" ? "text-center" : "border-l px-1.5"}`} style={{ left: piece.at * day, width: piece.days * day }}>
          {isMonths ? monthName(piece.day) : (
            <span className={piece.day === today && unit === "day" ? "rounded-sm bg-foreground px-1 py-0.5 font-medium text-background" : ""}>{Number(piece.day.slice(8))}</span>
          )}
        </div>
      ))}
    </div>
  );
});
TimeHeader.displayName = "TimeHeader";

type DatedLabel = Rec<"label"> & { readonly date: string };

/** The labels you work towards, each above its day. A name ends where the next one starts. */
const LabelFlags = ({ labels, scale: { start, length, zoom } }: { readonly labels: ReadonlyArray<DatedLabel>; readonly scale: Scale }) => (
  <div className="relative h-6 shrink-0" style={{ width: length * zoom.day }}>
    {labels.map((label, index) => {
      const next = labels[index + 1];
      const room = next === undefined ? 200 : Math.min(200, daysBetween(label.date, next.date) * zoom.day);
      return (
        <span key={label.id} title={`${label.name}, ${longDay(label.date)}`} className="absolute flex items-center gap-1.5 overflow-hidden text-xs leading-5 text-fg-2" style={{ left: (daysBetween(start, label.date) + 1) * zoom.day - 8, maxWidth: room }}>
          <LabelDot color={label.color} /> <span className="truncate">{label.name}</span>
        </span>
      );
    })}
  </div>
);

/** What lies behind the bars: weekends, months, today and the days of the labels. */
const Backdrop = ({ labels, scale, today }: { readonly labels: ReadonlyArray<DatedLabel>; readonly scale: Scale; readonly today: string }) => {
  const { start, length, zoom: { day, unit } } = scale;
  const months = useMemo(() => monthsIn({ start, length, zoom: zooms[0] }), [start, length]);
  return (
    <div
      aria-hidden
      className={`pointer-events-none absolute inset-y-0 ${besideSide}`}
      style={{ width: length * day, ...(unit === "month" ? {} : { backgroundImage: `repeating-linear-gradient(to right, transparent 0 ${5 * day}px, var(--hover) ${5 * day}px ${7 * day}px)` }) }}
    >
      {months.map((piece) => <span key={piece.day} className="absolute inset-y-0 border-l" style={{ left: piece.at * day }} />)}
      {labels.map((label) => <span key={label.id} className="absolute inset-y-0 border-l border-dashed" style={{ left: (daysBetween(start, label.date) + 1) * day - 1, borderLeftColor: colorOf(label.color) }} />)}
      <span data-today className="absolute inset-y-0 w-px bg-fg-3" style={{ left: (daysBetween(start, today) + 0.5) * day }} />
    </div>
  );
};

type Part = "all" | "from" | "until" | "new";

/** What a bar becomes when the mouse holds some part of it and is this many days further. */
const dragged = (before: Period, part: Part, days: number): Period => {
  if (part === "all") return { from: addDays(before.from, days), until: addDays(before.until, days) };
  if (part === "from") return { from: earliest(addDays(before.from, days), before.until), until: before.until };
  if (part === "until") return { from: before.from, until: latest(addDays(before.until, days), before.from) };
  const end = addDays(before.from, days);
  return { from: earliest(before.from, end), until: latest(before.from, end) };
};

/** How far the mouse moves before it's a drag and not a click. */
const DRAG_FROM = 4;

/** What the mouse holds, from when it goes down. */
interface Held {
  /** Where on the time line, in pixels. */
  readonly x: number;
  readonly part: Part;
  readonly before: Period;
  /** Where it is now. Nothing until it's far enough for a drag. */
  planned?: Period;
}

interface RowProps {
  readonly line: GanttTask;
  readonly scale: Scale;
  readonly color: string;
  readonly inside?: boolean;
  /** Whether its sub-tasks are folded away. Only for a task that has some here. */
  readonly isFolded?: boolean | undefined;
  readonly readOnly: boolean;
}

/** While you drag, this key puts the bar back. */
const CancelKey = ({ onCancel }: { readonly onCancel: () => void }) => {
  useKeys([["close", onCancel]]);
  return null;
};

const Row = ({ line: { task, planned }, scale: { start, length, zoom: { day } }, color, inside = false, isFolded, readOnly }: RowProps) => {
  const state = useHubState();
  const today = useToday();
  const open = useOpenTask();
  const isOpen = useSearch({ strict: false, select: (search) => search.task }) === task.id;
  const held = useRef<Held | undefined>(undefined);
  const wasDragged = useRef(false);
  const [moved, setMoved] = useState<Period | undefined>();

  const progress = progressOf(state, task.id);
  // Its sub-tasks say how long it takes, so only all of them together can move.
  const isSummary = plannedParts(state, task.id).length > 0;
  const isDone = placeOf(state, task) === "done";
  const shown = moved ?? planned;
  const isLate = planned !== undefined && !isDone && planned.until < today;

  const left = shown === undefined ? 0 : Math.max(0, daysBetween(start, shown.from));
  const right = shown === undefined ? 0 : Math.min(length, daysBetween(start, shown.until) + 1);
  const width = (right - left) * day;

  const hold = (event: PointerEvent<HTMLDivElement>) => {
    wasDragged.current = false;
    // Only the mouse: on a phone you swipe to scroll, and hold a task for its menu.
    if (readOnly || event.pointerType !== "mouse" || event.button !== 0 || !(event.target instanceof Element)) return;
    const part = event.target.closest<HTMLElement>("[data-part]")?.dataset["part"] as Part | undefined;
    if (planned !== undefined && part === undefined) return;
    const x = event.clientX - event.currentTarget.getBoundingClientRect().left;
    const under = addDays(start, Math.floor(x / day));
    // A new bar starts on the day under the mouse, and grows from its middle so that each day counts once you're on it.
    held.current = { x: planned === undefined ? (Math.floor(x / day) + 0.5) * day : x, part: part ?? "new", before: planned ?? { from: under, until: under } };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const now = held.current;
    if (now === undefined) return;
    const distance = event.clientX - event.currentTarget.getBoundingClientRect().left - now.x;
    if (now.planned === undefined && Math.abs(distance) < (now.part === "new" ? day / 2 + DRAG_FROM : DRAG_FROM)) return;
    wasDragged.current = true;
    const next = dragged(now.before, now.part, Math.round(distance / day));
    if (now.planned?.from === next.from && now.planned.until === next.until) return;
    now.planned = next;
    setMoved(next);
  };
  const letGo = (to?: Period) => {
    held.current = undefined;
    setMoved(undefined);
    if (to !== undefined) keepCursor(() => followRow(task.id, () => planTask(task, to)));
  };

  return (
    <TaskMenuArea
      taskId={task.id}
      role="button"
      tabIndex={0}
      data-row={task.id}
      aria-current={isOpen || undefined}
      aria-label={task.title}
      // Letting go of a bar is no click on its task.
      onClick={() => { if (!wasDragged.current) open(task.id); wasDragged.current = false; }}
      className="group/row relative flex h-9 w-max scroll-mt-20 scroll-mb-3 cursor-default outline-none select-none keyed:*:data-mark:bg-selected keyed:*:data-mark:inset-ring keyed:*:data-mark:inset-ring-fg-4/50 max-md:h-11"
    >
      <div className={`sticky left-0 z-10 flex ${side} shrink-0 items-center gap-2.5 border-r bg-background pr-2 ${inside ? "pl-11 max-md:pl-7" : "pl-5 max-md:pl-4"}`}>
        {progress === undefined || task.place === "done" ? <StatusButton task={task} /> : <ProgressIcon {...progress} />}
        <span title={task.title} className={`min-w-0 flex-1 truncate ${inside ? "" : "font-medium"} ${isDone ? "text-fg-3" : ""}`}>{task.title}</span>
        {isFolded !== undefined && (
          <IconButton
            label={isFolded ? "Show the sub-tasks" : "Hide the sub-tasks"}
            shortcut="fold"
            size="icon-sm"
            tabIndex={-1}
            aria-expanded={!isFolded}
            className="text-fg-4 aria-expanded:bg-transparent aria-expanded:text-fg-4"
            onClick={(event) => { event.stopPropagation(); toggleFold(task.id); }}
          >
            <ChevronRight className={isFolded ? "" : "rotate-90"} />
          </IconButton>
        )}
      </div>
      <div
        data-track
        onPointerDown={hold}
        onPointerMove={move}
        onPointerUp={() => letGo(held.current?.planned)}
        onPointerCancel={() => letGo()}
        className={`relative shrink-0 ${planned === undefined && !readOnly ? "pointer-fine:cursor-cell" : ""}`}
        style={{ width: length * day }}
      >
        {shown !== undefined && width > 0 && (
          <div
            data-bar={`${shown.from} ${shown.until}`}
            data-part="all"
            title={daysLabel(shown, today)}
            className={`absolute top-1/2 -translate-y-1/2 rounded-[5px] ${isSummary ? "h-2.5" : "h-5.5"} ${isDone ? "opacity-50" : ""} ${readOnly ? "" : "pointer-fine:cursor-grab pointer-fine:active:cursor-grabbing"}`}
            style={{ left: left * day + 1, width: width - 2, background: `color-mix(in oklab, ${color} 30%, var(--background))`, boxShadow: `inset 0 0 0 1px color-mix(in oklab, ${color} 65%, transparent)` }}
          >
            {progress !== undefined && <span aria-hidden className="absolute inset-y-0 left-0 rounded-[inherit]" style={{ width: `${(100 * progress.done) / progress.all}%`, background: color }} />}
            {/* A bar this narrow has no room for its ends. It can still be moved, and has more room closer by. */}
            {!readOnly && !isSummary && width >= 14 && (["from", "until"] as const).map((end) => (
              <span key={end} data-part={end} className={`absolute inset-y-0 w-2 pointer-fine:cursor-ew-resize ${end === "from" ? "-left-0.5" : "-right-0.5"}`} />
            ))}
            <span className={`pointer-events-none absolute top-1/2 left-full -translate-y-1/2 pl-2 text-xs whitespace-nowrap tabular-nums ${isLate ? "text-amber" : "text-fg-3"} ${isLate || moved !== undefined ? "" : "hidden group-focus/row:inline"}`}>
              <span className={moved !== undefined ? "" : "hidden group-focus/row:inline"}>{daysLabel(shown, today)}{(moved !== undefined || isLate) && ", "}</span>
              {moved !== undefined ? count(daysBetween(shown.from, shown.until) + 1, "day") : isLate && `${count(daysBetween(shown.until, today), "day")} late`}
            </span>
          </div>
        )}
      </div>
      {moved !== undefined && <CancelKey onCancel={() => letGo()} />}
      {/* Over the column that stays as well, which has to hide the bars behind it. */}
      <span aria-hidden data-mark className="pointer-events-none absolute inset-0 z-20 group-focus/row:bg-hover group-aria-[current]/row:bg-selected" />
    </TaskMenuArea>
  );
};

interface GanttProps {
  readonly project: ProjectRec;
  readonly gantt: GanttData;
  /** The label whose tasks these are, if they're only those. */
  readonly label: Rec<"label"> | undefined;
  readonly readOnly: boolean;
  readonly addLine: ReactNode;
}

export const Gantt = ({ project, gantt, label, readOnly, addLine }: GanttProps) => {
  const state = useHubState();
  const today = useToday();
  const zoomIndex = zoomCell.use();
  const zoom = zooms[zoomIndex] ?? zooms[1];
  const hidden = folded.use();
  const scroller = useRef<HTMLDivElement>(null);
  const corner = useRef<HTMLDivElement>(null);

  const allLabels = (label === undefined ? labelsIn(state, project.id) : [label]).filter((item): item is DatedLabel => item.date !== null);
  const plannedDays = gantt.planned.flatMap(({ planned }) => (planned === undefined ? [] : [planned.from, planned.until]));
  const { start, length } = rangeOf([...plannedDays, ...allLabels.map(({ date }) => date)], today, zoom);
  const scale: Scale = { start, length, zoom };
  const labels = allLabels.filter(({ date }) => daysBetween(start, date) >= 0 && daysBetween(start, date) < length);

  /** How much of the time line you see, in pixels. */
  const visible = () => (scroller.current?.clientWidth ?? 0) - (corner.current?.offsetWidth ?? 0);
  const showToday = (): void => {
    scroller.current?.scrollTo({ left: daysBetween(start, today) * zoom.day - visible() / 4 });
  };

  // It opens at today. After that the day in the middle stays there, also when the chart starts on another day or you zoom.
  const before = useRef<{ readonly start: string; readonly day: number } | undefined>(undefined);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element === null) return;
    const last = before.current;
    before.current = { start, day: zoom.day };
    if (last === undefined) showToday();
    if (last === undefined || (last.start === start && last.day === zoom.day)) return;
    const middle = visible() / 2;
    element.scrollLeft = ((element.scrollLeft + middle) / last.day + daysBetween(start, last.start)) * zoom.day - middle;
  });

  const scrollBy = (direction: 1 | -1): void => {
    scroller.current?.scrollBy({ left: (direction * visible()) / 6 });
  };
  useKeys([
    ["left", () => scrollBy(-1), noTaskOpen],
    ["right", () => scrollBy(1), noTaskOpen],
  ]);

  const color = colorOf(project.color);
  const shared = { scale, color, readOnly };
  const rows = (lines: GanttData["planned"]) =>
    lines.flatMap(({ parts, ...line }) => {
      const isFolded = hidden.has(line.task.id);
      return [
        <Row key={line.task.id} line={line} isFolded={parts.length === 0 ? undefined : isFolded} {...shared} />,
        ...(isFolded ? [] : parts.map((part) => <Row key={part.task.id} line={part} inside {...shared} />)),
      ];
    });

  return (
    <div ref={scroller} data-gantt className="@container relative min-h-0 flex-1 overflow-auto">
      <div className="relative isolate flex min-h-full w-max flex-col">
        <Backdrop labels={labels} scale={scale} today={today} />
        <div className="sticky top-0 z-30 flex shrink-0 border-b bg-background">
          <div ref={corner} className={`sticky left-0 z-10 flex ${side} shrink-0 items-center gap-0.5 border-r bg-background pr-2 pl-3 max-md:pl-2`}>
            <Button size="sm" variant="ghost" className="mr-auto text-fg-3" onClick={showToday}>Today</Button>
            <IconButton label="Zoom out" size="icon-sm" className="text-fg-3" disabled={zoom === zooms[0]} onClick={() => setZoom(zooms.indexOf(zoom) - 1)}><ZoomOut /></IconButton>
            <IconButton label="Zoom in" size="icon-sm" className="text-fg-3" disabled={zoom === zooms.at(-1)} onClick={() => setZoom(zooms.indexOf(zoom) + 1)}><ZoomIn /></IconButton>
          </div>
          <div>
            <TimeHeader start={start} length={length} today={today} {...zoom} />
            {labels.length > 0 && <LabelFlags labels={labels} scale={scale} />}
          </div>
        </div>
        {rows(gantt.planned)}
        {gantt.unplanned.length > 0 && (
          <div className="sticky left-0 z-20 w-[100cqw] shrink-0 bg-background px-2 pt-2 pb-0.5">
            <div className="flex h-8 items-center gap-2.5 rounded-md bg-group px-3 max-md:h-9.5 max-md:px-2">
              <StatusIcon place="next" />
              <h2 className="text-sm font-medium">Not planned</h2>
              <span className="text-fg-3 tabular-nums">{gantt.unplanned.length}</span>
              {!readOnly && <span className="ml-auto truncate text-fg-4 pointer-coarse:hidden">Drag across the days of a task to plan it</span>}
            </div>
          </div>
        )}
        {rows(gantt.unplanned)}
        {/* In line with the titles. What you add has no days yet. */}
        <div className={`sticky left-0 z-10 flex-1 ${side} border-r bg-background pb-6`}>{addLine}</div>
      </div>
    </div>
  );
};
