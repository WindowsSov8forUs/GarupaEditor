/** A package file's name without its directories, lower-cased; both `/` and `\` separate directories. */
export const lowerBasename = (path: string): string => path.replace(/\\/g, "/").split("/").pop()!.toLowerCase();
