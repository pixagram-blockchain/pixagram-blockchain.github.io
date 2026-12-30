// Is the user in the middle of something the page would lose if it were
// remounted? A node switch (pages/Index.js) waits for this before it does so.
//
// Read from the DOM rather than reported by each editor: the drawing, the
// title and the text of a new post live in component state only, and so do the
// comments being typed in several components. An editor that forgot to report
// would lose work without a trace.

const shown = (el) =>
    el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";

const typed = (el) =>
    String((el.value !== undefined ? el.value : el.textContent) || "").trim() !== "";

/** True while a dialog is open or a text field with several lines holds text. */
export const has_open_work = (root = document) =>
    Array.from(root.querySelectorAll('[role="dialog"]')).some(shown)
    || Array.from(root.querySelectorAll('textarea:not([readonly]), [contenteditable="true"]'))
        .some((el) => typed(el) && shown(el));
