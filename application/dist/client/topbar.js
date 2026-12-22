// Top bar: the editor account menu (Security, Sign out) and, on phones, the ☰ menu holding the site links.
(() => {
  const $ = id => document.getElementById(id);
  const bar = $("topbar"), menu = $("menuToggle"), account = $("accountMenuBtn"), list = $("accountMenuList");
  if (!bar || !menu || !account || !list) return;
  const setMenu = open => {
    bar.classList.toggle("menu-open", open);
    menu.setAttribute("aria-expanded", String(open));
    menu.setAttribute("aria-label", open ? "Close menu" : "Open menu");
  };
  const setAccount = open => {
    account.setAttribute("aria-expanded", String(open));
    list.classList.toggle("open", open);
  };
  menu.addEventListener("click", () => setMenu(!bar.classList.contains("menu-open")));
  account.addEventListener("click", () => {
    const open = account.getAttribute("aria-expanded") !== "true";
    setAccount(open);
    if (open) list.querySelector("a:not([hidden])")?.focus();
  });
  // Close on Escape, on a click elsewhere, and after choosing a link.
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    if (account.getAttribute("aria-expanded") === "true") { setAccount(false); account.focus(); }
    else if (bar.classList.contains("menu-open")) { setMenu(false); menu.focus(); }
  });
  document.addEventListener("click", event => {
    if (!event.target.closest("#accountMenu")) setAccount(false);
    if (!bar.contains(event.target)) setMenu(false);
  });
  $("topMenu").addEventListener("click", event => {
    if (event.target.closest("a, #updateLogBtn")) { setMenu(false); setAccount(false); }
  });
  addEventListener("hashchange", () => { setMenu(false); setAccount(false); });
})();
