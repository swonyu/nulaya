/* Progressive enhancement only: navigation, policy and FAQ work without JavaScript. */
(() => {
  const storageKey = 'nulaya:help:theme';
  const choices = new Set(['system', 'light', 'dark']);
  let current = 'system';
  try {
    const saved = localStorage.getItem(storageKey);
    if (choices.has(saved)) current = saved;
  } catch { /* Storage is optional. */ }
  document.documentElement.dataset.theme = current;
  document.addEventListener('DOMContentLoaded', () => {
    const select = document.querySelector('#theme-choice');
    if (!select) return;
    select.value = current;
    select.addEventListener('change', () => {
      if (!choices.has(select.value)) return;
      document.documentElement.dataset.theme = select.value;
      try { localStorage.setItem(storageKey, select.value); } catch { /* Keep the current page usable. */ }
    });
  });
})();
