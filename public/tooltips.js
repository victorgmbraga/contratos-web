// Tooltips da barra de ferramentas e do aviso de janela de resultados.
export function isClosingDialogHover(event) {
  // Um diálogo em transição pode devolver o hover ao controle sem movimento do ponteiro.
  const previous = /** @type {Element | null} */ (event.relatedTarget);
  return !!previous?.closest?.('dialog:not([open])');
}

export function createTooltips({ window, state, $: getElementById, toolbarButtonIds }) {
  const $ = getElementById;
  let windowTimer = 0,
    windowHovered = false;
  function cancelWindowHide() {
    clearTimeout(windowTimer);
    windowTimer = 0;
  }
  function hideWindowTooltip() {
    cancelWindowHide();
    windowHovered = false;
    $('window-warning-tooltip').hidden = true;
  }
  function scheduleWindowHide(event) {
    const marker = $('window-warning'),
      tooltip = $('window-warning-tooltip');
    if ([marker, tooltip].includes(event?.relatedTarget) || marker.matches?.(':focus')) return;
    cancelWindowHide();
    windowTimer = setTimeout(hideWindowTooltip, 150);
  }
  function hideTooltips() {
    hideWindowTooltip();
    for (const id of toolbarButtonIds) $(`${id}-tooltip`).hidden = true;
    $('repository-link-tooltip').hidden = true;
  }
  function bindTooltip(marker, tooltip) {
    const show = () => showTooltip(marker, tooltip),
      hide = () => {
        tooltip.hidden = true;
      };
    marker.addEventListener('mouseenter', event => {
      if (!isClosingDialogHover(event)) show();
    });
    marker.addEventListener('mouseleave', hide);
    marker.addEventListener('focus', show);
    marker.addEventListener('blur', hide);
    marker.addEventListener('click', hide);
  }
  function showTooltip(marker, tooltip) {
    if (marker.hidden || !tooltip.textContent || marker.closest?.('#more-actions')) return;
    hideTooltips();
    tooltip.hidden = false;
    positionTooltip(marker, tooltip);
  }
  function positionTooltip(marker, tooltip) {
    const anchor = marker.getBoundingClientRect(),
      box = tooltip.getBoundingClientRect(),
      gap = 8;
    const left = Math.max(
      gap,
      Math.min(anchor.left + (anchor.width - box.width) / 2, window.innerWidth - box.width - gap)
    );
    const above = anchor.top - box.height - gap;
    const top = above >= gap ? above : Math.min(anchor.bottom + gap, window.innerHeight - box.height - gap);
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${Math.max(gap, top)}px`;
  }
  function showWindowTooltip() {
    cancelWindowHide();
    if (state.status !== 'loading') showTooltip($('window-warning'), $('window-warning-tooltip'));
  }
  function bindWindowTooltip() {
    const marker = $('window-warning'),
      tooltip = $('window-warning-tooltip');
    marker.addEventListener('mouseenter', showWindowTooltip);
    marker.addEventListener('mouseleave', scheduleWindowHide);
    marker.addEventListener('focus', showWindowTooltip);
    marker.addEventListener('blur', () => {
      if (!windowHovered && !tooltip.matches?.(':hover')) hideWindowTooltip();
    });
    tooltip.addEventListener('mouseenter', () => {
      windowHovered = true;
      cancelWindowHide();
    });
    tooltip.addEventListener('mouseleave', event => {
      windowHovered = false;
      scheduleWindowHide(event);
    });
  }
  return { bindTooltip, bindWindowTooltip, hideTooltips, hideWindowTooltip, positionTooltip };
}
