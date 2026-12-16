// Galería de la portada: "Foto original" / "Figura 3D" cambia la imagen de todos los ejemplos (se funden en CSS),
// y los ejemplos pasan de lado deslizando o con las flechas.
const compare = document.querySelector('.compare');
if (compare) {
  const slides = compare.querySelector('.compare-slides');
  const items = [...slides.children];
  const count = compare.querySelector('.compare-count');
  const prev = compare.querySelector('.compare-prev');
  const next = compare.querySelector('.compare-next');
  const smooth = () => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');

  for (const button of compare.querySelectorAll('[data-show]')) {
    button.addEventListener('click', () => {
      compare.dataset.view = button.dataset.show;
      for (const other of compare.querySelectorAll('[data-show]'))
        other.setAttribute('aria-pressed', String(other === button));
    });
  }

  // Hasta dónde puede llegar cada ejemplo: en pantallas anchas los últimos no alcanzan el borde izquierdo y se
  // quedan todos en el final del recorrido.
  const reach = (item) => Math.min(item.offsetLeft, slides.scrollWidth - slides.clientWidth);
  // El ejemplo a la vista es el que puede llegar más cerca de la posición actual; ante un empate (varios en el
  // final del recorrido) se queda el que ya estaba.
  const current = () =>
    items.reduce(
      (best, item, i) =>
        Math.abs(reach(item) - slides.scrollLeft) < Math.abs(reach(items[best]) - slides.scrollLeft) - 1 ? i : best,
      index
    );
  // El ejemplo actual se recuerda: calcularlo desde la posición fallaba si se tocaba una flecha a mitad de la animación.
  let index = 0;
  const show = () => {
    count.textContent = index + 1 + ' de ' + items.length;
    prev.disabled = index === 0;
    next.disabled = index === items.length - 1;
  };
  // Las flechas deslizan con una animación propia (el deslizamiento del navegador tardaba en partir y el imán
  // de cada ejemplo a veces lo devolvía). Mientras se mueve, el imán se apaga y la posición no se vuelve a leer.
  let target = null;
  let frame = 0;
  const go = (to) => {
    index = Math.max(0, Math.min(items.length - 1, to));
    show();
    cancelAnimationFrame(frame);
    const from = slides.scrollLeft;
    target = reach(items[index]);
    const duration = smooth() === 'smooth' ? 350 : 0;
    const start = performance.now();
    slides.style.scrollSnapType = 'none';
    const step = (now) => {
      const t = duration ? Math.min(1, (now - start) / duration) : 1;
      slides.scrollLeft = from + (target - from) * (1 - (1 - t) ** 3);
      if (t < 1) frame = requestAnimationFrame(step);
      else {
        slides.style.scrollSnapType = '';
        target = null;
      }
    };
    frame = requestAnimationFrame(step);
  };
  // Si la persona desliza con el dedo, la rueda o el trackpad, manda ella.
  for (const type of ['pointerdown', 'wheel', 'touchstart'])
    slides.addEventListener(
      type,
      () => {
        cancelAnimationFrame(frame);
        slides.style.scrollSnapType = '';
        target = null;
      },
      { passive: true }
    );
  prev.addEventListener('click', () => go(index - 1));
  next.addEventListener('click', () => go(index + 1));
  // Al deslizar con el dedo, el contador sigue el ejemplo a la vista mientras se mueve (una vez por cuadro).
  let queued = false;
  slides.addEventListener(
    'scroll',
    () => {
      if (queued || target !== null) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        if (target !== null) return;
        index = current();
        show();
      });
    },
    { passive: true }
  );
  slides.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    go(index + (event.key === 'ArrowRight' ? 1 : -1));
  });
  show();
}
