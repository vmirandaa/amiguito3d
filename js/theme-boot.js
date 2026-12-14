// Modo claro u oscuro antes de pintar la página (sin parpadeo). Va como script clásico al principio de cada página
// (en 404.html, al inicio del <body>, después de fijar la base), después de <meta name="theme-color">: no es módulo
// porque estos se ejecutan tarde.
(function () {
  document.documentElement.classList.add('js');
  var saved = null;
  try {
    saved = localStorage.getItem('amiguito-theme');
  } catch (e) {
    /* almacenamiento bloqueado: queda el modo oscuro */
  }
  // El sitio abre en oscuro (la noche de la dirección Cinematográfica); el modo claro solo si la persona lo eligió.
  // <meta name="theme-color"> ya trae el color oscuro en cada página.
  if (saved === 'light') {
    var meta = document.querySelector('meta[name=theme-color]');
    if (meta) meta.content = '#f4f6fa';
  } else {
    document.documentElement.dataset.mode = 'dark';
  }
})();
