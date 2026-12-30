import { dueReminders, markReminded } from "@hub/domain/rules";
import { useEffect } from "react";

import { desktop } from "../desktop.ts";
import { hub, useHubState, useToday } from "../hub.ts";
import { count } from "../ui/format.ts";
import { say } from "../ui/Toast.tsx";

const FIRST_HOUR = 8;

/** The hub's only notification: a date you set on a task has come. */
export const Reminders = () => {
  const { task } = useHubState();
  const today = useToday();
  useEffect(() => {
    const check = () => {
      if (new Date().getHours() < FIRST_HOUR) return;
      const due = dueReminders({ ...hub.store.state, task }, today);
      const canNotify = desktop !== undefined || ("Notification" in window && Notification.permission === "granted");
      // Wait until someone can see it: a hidden tab without notifications would use it up unseen.
      if (due.length === 0 || (!canNotify && document.visibilityState === "hidden")) return;
      const [first] = due;
      const title = due.length === 1 ? (first?.title ?? "") : `${count(due.length, "task")} for today`;
      const body = due.length === 1 ? "You wanted to be reminded today." : due.slice(0, 4).map((task) => task.title).join("\n");
      if (desktop !== undefined) desktop.notify(title, body);
      else if (canNotify) {
        // oxlint-disable-next-line no-new -- Creating it is what shows it.
        new Notification(title, { body, icon: "/icon-192.png" });
      }
      else say(due.length === 1 ? `Reminder: ${title}` : title);
      hub.act(markReminded(due));
    };
    check();
    const timer = setInterval(check, 60_000);
    return () => clearInterval(timer);
  }, [task, today]);
  return null;
};
