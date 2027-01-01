import type { PullRequest } from "@hub/contracts/model";

import type { Rec } from "./state.ts";

const address = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+\/[\w.-]+)\/pull\/([1-9]\d{0,8})(?:[/?#]\S*)?$/i;

/** The pull request that an address on GitHub is about, also from one of its other tabs. */
export const readPullRequest = (text: string): Omit<PullRequest, "state"> | undefined => {
  const [, repository, number] = address.exec(text.trim()) ?? [];
  return repository === undefined ? undefined : { url: `https://github.com/${repository}/pull/${number}`, repository, number: Number(number) };
};

/** It came from the task's thread, and the thread keeps saying which one it is. */
export const isFromThread = (task: Rec<"task">): boolean => task.pullRequest !== null && task.place === "t3" && task.handoff?.status === "started";
