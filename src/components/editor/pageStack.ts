/**
 * Application page stack, like the original ScreenManager: PushUIScreen enters a page and
 * BackUIScreen returns to the one below. Home ("entrance") is the root; the editor is one
 * page entered from it, not the fallback when nothing is open.
 */
export type AppPage = "entrance" | "editor" | "search" | "live" | "song" | "songEdit" | "cards" | "cardDetail";
export type PageStack = readonly AppPage[];

export const HOME_STACK: PageStack = Object.freeze(["entrance"]);
export const EDITOR_STACK: PageStack = Object.freeze(["entrance", "editor"]);

export const topPage = (stack: PageStack): AppPage => stack[stack.length - 1]!;

export function pushPage(stack: PageStack, page: AppPage): PageStack {
  return topPage(stack) === page ? stack : [...stack, page];
}

/** Song information, its editing and live preparation are siblings: opening one replaces another
 * instead of stacking on it. */
export function openDetailPage(stack: PageStack, page: "song" | "songEdit" | "live"): PageStack {
  const top = topPage(stack);
  if (top === page) return stack;
  return top === "song" || top === "songEdit" || top === "live" ? [...stack.slice(0, -1), page] : [...stack, page];
}

export function popPage(stack: PageStack): PageStack {
  return stack.length > 1 ? stack.slice(0, -1) : stack;
}

/** A finished live leaves preparation for the song list it was chosen from, otherwise for the
 * editor; the original's Home exit is replaced by the page the player came from. */
export function leaveLivePreparation(stack: PageStack): PageStack {
  if (topPage(stack) !== "live") return stack;
  if (stack.includes("search")) return returnToPage(stack, "search");
  return stack.includes("editor") ? returnToPage(stack, "editor") : popPage(stack);
}

/** Returns to a page still shown (a cancelled or failed preparation keeps the visible one). */
export function returnToPage(stack: PageStack, page: AppPage): PageStack {
  const index = stack.lastIndexOf(page);
  if (index >= 0) return stack.slice(0, index + 1);
  return page === "entrance" ? HOME_STACK : [...HOME_STACK, page];
}
