/**
 * A check of ours stopped the action before any request, and its message is already in the reader's language: it is
 * shown as the reason. The text of any other `Error` is a developer's and stays under "Details".
 */
export class WordedError extends Error {}
