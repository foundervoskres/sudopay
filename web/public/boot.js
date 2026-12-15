// Runs before the first paint: the owner's pages get the admin background and the theme picked there.
// The checkout (/pay, /l, /d) keeps its own look. The server's CSP allows no inline scripts, hence a file.
if (!/^\/(pay|l|d)\//.test(location.pathname)) {
  document.documentElement.classList.add("owner");
  document.title = "SudoPay";
  try {
    const theme = localStorage.getItem("sudopay:theme");
    if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
  } catch {
    /* private mode */
  }
}
