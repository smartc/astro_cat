/**
 * Keyboard control shared by every dialog.
 *
 * Mark the overlay with data-dialog, its close button with data-dialog-close and,
 * if it steps through a list, those buttons with data-dialog-prev and data-dialog-next.
 * Keys only reach the dialog on top. A field that uses a key itself should stop it.
 */
document.addEventListener('keydown', (event) => {
    const part = { Escape: 'close', ArrowLeft: 'prev', ArrowRight: 'next' }[event.key];
    if (!part || event.repeat || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    if (part !== 'close' && event.target.closest('input, textarea, select')) return;

    const layer = (dialog) => Number(getComputedStyle(dialog).zIndex) || 0;
    // sort is stable, so of two on the same layer the later one is on top
    const top = [...document.querySelectorAll('[data-dialog]')].sort((a, b) => layer(a) - layer(b)).pop();
    if (!top) return;
    event.stopPropagation();
    top.querySelector(`[data-dialog-${part}]`)?.click();
});
