// Landing page is fully static; this only stamps the footer year.
const yearEl = document.querySelector<HTMLElement>("[data-year]");
if (yearEl) yearEl.textContent = String(new Date().getFullYear());
