import './style.css';

try {
  if (localStorage.getItem('wm-theme') === 'dark') {
    document.documentElement.setAttribute('data-theme', 'dark');
    document.documentElement.style.colorScheme = 'dark';
  }
} catch {
  /* ignore */
}
