(() => {
  "use strict";

  const compact = matchMedia("(max-width: 760px), (max-height: 555px)");
  const settings = document.getElementById("settings-dialog");
  const syncSettings = () => {
    if (compact.matches) {
      if (settings.open && !settings.matches(":modal")) settings.close();
      return;
    }
    if (settings.matches(":modal")) settings.close();
    if (!settings.open) settings.show();
  };
  compact.addEventListener("change", syncSettings);
  syncSettings();

  for (const button of document.querySelectorAll("[data-open-dialog]")) {
    const dialog = document.getElementById(button.dataset.openDialog);
    button.addEventListener("click", () => {
      if (!dialog.open) dialog.showModal();
    });
  }
  for (const button of document.querySelectorAll("[data-dialog-close]")) {
    const dialog = button.closest("dialog");
    button.addEventListener("click", () => dialog.close());
  }

  const list = document.querySelector(".view-tabs");
  const tabs = [...list.querySelectorAll("[role=tab]")];
  function select(selected) {
    for (const tab of tabs) {
      const active = tab === selected;
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
      document.getElementById(tab.getAttribute("aria-controls")).hidden = !active;
    }
  }
  list.addEventListener("click", event => {
    const button = event.target.closest("[role=tab]");
    if (button) select(button);
  });
  list.addEventListener("keydown", event => {
    const index = tabs.indexOf(event.target);
    if (index < 0) return;
    let next;
    switch (event.key) {
      case "ArrowLeft": next = (index + tabs.length - 1) % tabs.length; break;
      case "ArrowRight": next = (index + 1) % tabs.length; break;
      case "Home": next = 0; break;
      case "End": next = tabs.length - 1; break;
      default: return;
    }
    event.preventDefault();
    select(tabs[next]);
    tabs[next].focus();
  });
})();
