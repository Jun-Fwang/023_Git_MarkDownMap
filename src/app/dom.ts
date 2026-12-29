/**
 * Typing targets that handle their own keys and undo (inputs, the block editor). The mind
 * map's hidden input (`data-key-catcher`) only waits for the first letter, so it is not one.
 */
export const isTextInput = (target: EventTarget | null) =>
  target instanceof Element &&
  !target.closest('[data-key-catcher]') &&
  !!target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), .milkdown');
