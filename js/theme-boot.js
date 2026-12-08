// Modo claro u oscuro antes de pintar la página (sin parpadeo). Va como script clásico al principio de cada página
// (en 404.html, al inicio del <body>, después de fijar la base), después de <meta name="theme-color">: no es módulo
// porque estos se ejecutan tarde.
(function () {
  document.documentElement.classList.add('js');
  var saved = null;
  try {
    saved = localStorage.getItem('forma-theme');
  } catch (e) {
    /* almacenamiento bloqueado: se sigue la preferencia del sistema */
  }
  if (saved === 'dark' || (saved !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches)) {
    document.documentElement.dataset.mode = 'dark';
    var meta = document.querySelector('meta[name=theme-color]');
    if (meta) meta.content = '#171b18';
  }
})();
